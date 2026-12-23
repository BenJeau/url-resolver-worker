import {
  EmbeddedCandidateSource,
  EmbeddedHostMatcher,
  EmbeddedPathMatcher,
  EmbeddedRedirectRule,
  embeddedRedirectRules,
} from "./embedded-url-rules";

const MAX_EXTRACTION_DEPTH = 10;
export type EmbeddedExtractionResult = {
  destination: URL;
  ruleId: string | null;
  hops: Array<{ next_url: string; rule_id: string }>;
};

function endsWithHostname(hostname: string, suffix: string): boolean {
  return hostname === suffix || hostname.endsWith(`.${suffix}`);
}

function isHttpOrHttps(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

function decodeRecursively(value: string): string {
  let current = value;
  for (let i = 0; i < 2; i += 1) {
    try {
      const decoded = decodeURIComponent(current);
      if (decoded === current) break;
      current = decoded;
    } catch {
      break;
    }
  }
  return current;
}

function parseEmbeddedCandidate(candidate: string): URL | null {
  const decoded = decodeRecursively(candidate.trim());
  if (decoded.length === 0) return null;

  const tryParse = (input: string): URL | null => {
    try {
      const parsed = new URL(input);
      return isHttpOrHttps(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(decoded);
  if (direct) return direct;

  if (!decoded.includes("://")) {
    return tryParse(`https://${decoded}`);
  }

  return null;
}

function matchesHost(
  hostname: string,
  matcher: EmbeddedHostMatcher | undefined,
): boolean {
  if (!matcher) return true;
  if (matcher.equals && !matcher.equals.includes(hostname)) return false;
  if (
    matcher.includes &&
    !matcher.includes.some((value) => hostname.includes(value))
  ) {
    return false;
  }
  if (
    matcher.suffix &&
    !matcher.suffix.some((suffix) => endsWithHostname(hostname, suffix))
  ) {
    return false;
  }
  if (matcher.regex && !matcher.regex.test(hostname)) return false;
  return true;
}

function matchesPath(
  pathname: string,
  matcher: EmbeddedPathMatcher | undefined,
): boolean {
  if (!matcher) return true;
  if (matcher.equals && !matcher.equals.includes(pathname)) return false;
  if (
    matcher.startsWith &&
    !matcher.startsWith.some((prefix) => pathname.startsWith(prefix))
  ) {
    return false;
  }
  return true;
}

function decodeBase64Url(value: string): string | null {
  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/** Proofpoint v3 `**X` run lengths: index in this alphabet, plus 2. */
const PROOFPOINT_V3_RUN_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function substituteProofpointV3(
  mangled: string,
  replaced: string,
): string | null {
  let result = "";
  let next = 0;

  for (let i = 0; i < mangled.length; i += 1) {
    if (mangled[i] !== "*") {
      result += mangled[i];
      continue;
    }

    if (i + 2 < mangled.length && mangled[i + 1] === "*") {
      const runIndex = PROOFPOINT_V3_RUN_ALPHABET.indexOf(mangled[i + 2]);
      if (runIndex < 0) return null;
      const runLength = runIndex + 2;
      if (next + runLength > replaced.length) return null;
      result += replaced.slice(next, next + runLength);
      next += runLength;
      i += 2;
      continue;
    }

    if (next >= replaced.length) return null;
    result += replaced[next];
    next += 1;
  }

  return next === replaced.length ? result : null;
}

function decodeProofpointV3(url: URL): string | null {
  // `?` inside the wrapped URL is parsed into `search`, so match the raw path
  // plus query rather than `pathname` alone.
  const raw = `${url.pathname}${url.search}`;
  const match = raw.match(/^\/v3\/__(.+?)__;(.*?)(?:!|$)/);
  if (!match) return null;

  let mangled = match[1].replace(/^([a-zA-Z0-9+.-]+:\/)([^/])/, "$1/$2");
  try {
    mangled = decodeURIComponent(mangled);
  } catch {
    // Keep the raw mangled URL when it is not percent-encoded.
  }

  if (!mangled.includes("*")) return mangled;

  const replaced = decodeBase64Url(match[2]);
  if (replaced === null) return null;
  return substituteProofpointV3(mangled, replaced);
}

function extractBySource(
  url: URL,
  source: EmbeddedCandidateSource,
): string | null {
  if (source.type === "query_param") {
    for (const key of source.keys) {
      const value = url.searchParams.get(key);
      if (value) return value;
    }
    return null;
  }

  if (source.type === "query_param_base64") {
    for (const key of source.keys) {
      let value = url.searchParams.get(key);
      if (!value) continue;
      if (source.prefix) {
        if (!value.startsWith(source.prefix)) continue;
        value = value.slice(source.prefix.length);
      }
      const decoded = decodeBase64Url(value);
      if (decoded) return decoded;
    }
    return null;
  }

  if (source.type === "path_prefix") {
    if (!url.pathname.startsWith(source.prefix)) return null;
    return url.pathname.slice(source.prefix.length);
  }

  if (source.type === "path_regex") {
    return `${url.pathname}${url.search}`.match(source.pattern)?.[1] ?? null;
  }

  if (source.type === "path_last_segment") {
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.length < 2) return null;
    return segments.at(-1) ?? null;
  }

  if (source.type === "proofpoint_v2") {
    const value = url.searchParams.get("u");
    if (!value) return null;
    return value.replace(/_/g, "/").replace(/-/g, "%");
  }

  if (source.type === "proofpoint_v3") {
    return decodeProofpointV3(url);
  }

  return null;
}

function extractCandidateByRule(
  url: URL,
  rule: EmbeddedRedirectRule,
): URL | null {
  const hostname = url.hostname.toLowerCase();

  if (!matchesHost(hostname, rule.host)) return null;
  if (!matchesPath(url.pathname, rule.path)) return null;

  for (const source of rule.candidate_sources) {
    const candidate = extractBySource(url, source);
    if (!candidate) continue;
    const parsed = parseEmbeddedCandidate(candidate);
    if (parsed) return parsed;
  }

  return null;
}

function extractOnce(url: URL): { destination: URL; ruleId: string } | null {
  for (const rule of embeddedRedirectRules) {
    const parsed = extractCandidateByRule(url, rule);
    if (parsed) {
      return { destination: parsed, ruleId: rule.id };
    }
  }
  return null;
}

export function extractEmbeddedDestination(url: URL): EmbeddedExtractionResult {
  let current = url;
  let ruleId: string | null = null;
  const hops: Array<{ next_url: string; rule_id: string }> = [];
  const seen = new Set<string>([current.toString()]);

  for (let i = 0; i < MAX_EXTRACTION_DEPTH; i += 1) {
    const extracted = extractOnce(current);
    if (!extracted) break;

    const next = extracted.destination.toString();
    if (seen.has(next)) break;
    seen.add(next);
    current = extracted.destination;
    ruleId = extracted.ruleId;
    hops.push({ next_url: next, rule_id: extracted.ruleId });
  }

  return { destination: current, ruleId, hops };
}
