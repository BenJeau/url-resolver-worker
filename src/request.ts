export type NormalizedTarget = {
  raw: string;
  target: URL;
};

/** Longest accepted target URL (query string or POST body), in bytes. */
export const MAX_URL_LENGTH = 32 * 1024;

const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):\/\//i;
// "mailto:x", "javascript:x", "data:x", ... (but not "host:8080").
const OPAQUE_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:(?!\/\/|\d)/i;

/** Error that should be reported to the caller with a specific HTTP status. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

/**
 * Parses user input into an http(s) URL. A missing scheme defaults to
 * `https://`; any other explicit scheme, or input that does not parse as a
 * URL with a hostname, yields `null`.
 */
function normalizeTarget(raw: string): NormalizedTarget | null {
  const scheme = raw.match(SCHEME_PATTERN)?.[1].toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https") return null;
  if (!scheme && OPAQUE_SCHEME_PATTERN.test(raw)) return null;

  try {
    const target = new URL(scheme ? raw : `https://${raw}`);
    if (!target.hostname) return null;
    return { raw, target };
  } catch {
    return null;
  }
}

async function readBodyText(request: Request): Promise<string> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (declaredLength > MAX_URL_LENGTH) {
    throw new RequestError(413, "Request body is too large.");
  }
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > MAX_URL_LENGTH) {
      await reader.cancel();
      throw new RequestError(413, "Request body is too large.");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Query parameters the resolver itself understands. A later `url=` is not
 * treated as an option: unencoded wrappers such as Google `/url?sa=t&url=`
 * and Safe Links use that name for the destination.
 */
const RESOLVER_PARAMS = new Set([
  "user-agent",
  "debug",
  "enforce-http-scheme",
  "extract-response-body",
  "stop-on-cross-domain",
  "follow-meta-refresh",
]);

// A percent-encoded value (encodeURIComponent) never contains these literally.
const UNENCODED_URL_PATTERN = /[/?:=]/;

function paramName(segment: string): string {
  const name = segment.split("=", 1)[0];
  try {
    return decodeURIComponent(name.replace(/\+/g, " ")).toLowerCase();
  } catch {
    return name.toLowerCase();
  }
}

/**
 * Reads the `url` query parameter, tolerating a target URL that was pasted in
 * without percent-encoding, e.g. `/?url=https://a.com/p?x=1&y=2`.
 *
 * Browsers and `URLSearchParams` would split that at the first `&` and drop
 * `y=2` (and also turn `+` into a space). When the raw value is clearly
 * unencoded, `+` is preserved. Following `&` segments are re-attached only
 * when the raw value already contains `?`, and only until the first resolver
 * option. A later `url=` stays part of the target. Properly encoded values
 * are decoded as usual.
 */
export function extractUrlParam(url: URL): string | null {
  const segments = url.search.replace(/^\?/, "").split("&");
  const index = segments.findIndex((segment) => paramName(segment) === "url");
  if (index === -1) return null;

  const raw = segments[index].slice(segments[index].indexOf("=") + 1);
  if (!segments[index].includes("=") || !UNENCODED_URL_PATTERN.test(raw)) {
    return url.searchParams.get("url");
  }

  // Re-attach only when the target already has a query string. Otherwise a
  // trailing API or cache-buster param would be glued onto the path.
  if (!raw.includes("?")) return raw;

  const parts = [raw];
  for (const segment of segments.slice(index + 1)) {
    if (RESOLVER_PARAMS.has(paramName(segment))) break;
    parts.push(segment);
  }
  return parts.join("&");
}

export async function extractUrl(
  request: Request,
  url: URL,
): Promise<NormalizedTarget | null> {
  const extractedUrl =
    request.method === "POST"
      ? await readBodyText(request)
      : extractUrlParam(url);
  if (!extractedUrl) return null;
  if (extractedUrl.length > MAX_URL_LENGTH) {
    throw new RequestError(413, "URL is too long.");
  }
  return normalizeTarget(extractedUrl.trim());
}

export function extractDebugFlag(url: URL): boolean {
  const rawDebug = url.searchParams.get("debug");
  return rawDebug?.trim().toLowerCase() === "true";
}

export function extractEnforceHttpSchemeFlag(url: URL): boolean {
  const rawEnforce = url.searchParams.get("enforce-http-scheme");
  return rawEnforce?.trim().toLowerCase() !== "false";
}

export function extractExtractResponseBodyFlag(url: URL): boolean {
  const raw = url.searchParams.get("extract-response-body");
  return raw?.trim().toLowerCase() === "true";
}

export function extractStopOnCrossDomainFlag(url: URL): boolean {
  const raw = url.searchParams.get("stop-on-cross-domain");
  return raw?.trim().toLowerCase() !== "false";
}

export function extractFollowMetaRefreshFlag(url: URL): boolean {
  const raw = url.searchParams.get("follow-meta-refresh");
  return raw?.trim().toLowerCase() === "true";
}
