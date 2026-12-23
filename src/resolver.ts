import { env } from "cloudflare:workers";

import { ContinueDomains, isContinueDomain } from "./continue-hop-domains";
import { extractEmbeddedDestination } from "./embedded-url";
import { findMetaRefreshUrl, META_REFRESH_SCAN_BYTES } from "./meta-refresh";
import { NormalizedTarget } from "./request";
import {
  selectRandomUserAgents,
  SelectedUserAgent,
  UserAgentType,
} from "./user-agent";
import { WorkerInfo } from "./worker";

type HeaderMap = Record<string, string>;
type HopMethod = "HEAD" | "GET";

type StopReason =
  | "non_redirect_status"
  | "missing_location_header"
  | "invalid_location_header"
  | "same_url_redirect"
  | "cross_domain_redirect"
  | "max_hops_reached"
  | "upstream_timeout";

type UserAgentRetryReason =
  | "app_store_redirect"
  | "non_http_https_scheme"
  | "non_redirect_status"
  | "missing_location_header"
  | "invalid_location_header"
  | "same_url_redirect"
  | "upstream_timeout";

type AttemptedUserAgent = SelectedUserAgent & {
  retry_reason?: UserAgentRetryReason;
  resolved_url?: string | null;
};

type UserAgentRetryDetails = {
  reason: UserAgentRetryReason;
  resolved_url: string | null;
};

type ResolveHopResponse = {
  headers: HeaderMap;
  body?: string;
  /** Present and true when `body` was cut at MAX_RESPONSE_BODY_BYTES. */
  body_truncated?: true;
};

/** Largest response body returned when `extract-response-body=true`. */
export const MAX_RESPONSE_BODY_BYTES = 1024 * 1024;

type ResolveHop = {
  type: "resolve";
  request: {
    url: string;
    method: HopMethod;
    user_agents?: AttemptedUserAgent[];
  };
  next_url: string | null;
  /** How `next_url` was discovered; absent for a plain `Location` header. */
  redirect_type?: "meta_refresh";
  status: number;
  timing_ms: number;
  response?: ResolveHopResponse;
};

type ExtractionHop = {
  type: "extraction";
  next_url: string;
  rule_id: string;
};

type ResolveResult = {
  urls: {
    input: string;
    normalized: string;
    raw_destination: string;
    destination: string;
  };
  embedded_url_rule: string | null;
  user_agent: SelectedUserAgent | null;
  stop_reason: StopReason;
  redirects_followed: number;
  status: number;
  timing_ms: number;
  worker?: WorkerInfo;
  hops: Array<ResolveHop | ExtractionHop>;
};

const APP_STORE_HOSTNAMES = new Set([
  "play.google.com",
  "market.android.com",
  "apps.apple.com",
  "itunes.apple.com",
]);
const MOBILE_USER_AGENTS = new Set(["ios", "android"]);

async function readCappedText(
  response: Response,
  maxBytes = MAX_RESPONSE_BODY_BYTES,
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: "", truncated: false };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let text = "";
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const remaining = maxBytes - received;
    if (value.byteLength > remaining) {
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      truncated = true;
      await reader.cancel();
      break;
    }
    received += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  return { text: text + decoder.decode(), truncated };
}

/** Releases the connection for a response whose body we will not read. */
async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Already consumed or errored; nothing to release.
  }
}

function headersToObject(headers: Headers): HeaderMap {
  return Object.fromEntries(headers.entries());
}

function resolveLocationUrl(rawLocation: string, base: URL): URL | null {
  try {
    return new URL(rawLocation, base);
  } catch {
    return null;
  }
}

function isHttpOrHttps(url: URL): boolean {
  return url.protocol === "http:" || url.protocol === "https:";
}

function isMobileUserAgentType(userAgentType: UserAgentType): boolean {
  return MOBILE_USER_AGENTS.has(userAgentType);
}

function isAppStoreRedirectUrl(url: URL): boolean {
  if (!isHttpOrHttps(url)) return false;
  return APP_STORE_HOSTNAMES.has(url.hostname.toLowerCase());
}

function canonicalHostnameForDomainMatch(hostname: string): string {
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  return normalized.startsWith("www.") ? normalized.slice(4) : normalized;
}

function isEquivalentDomain(originHost: string, nextHost: string): boolean {
  return (
    canonicalHostnameForDomainMatch(originHost) ===
    canonicalHostnameForDomainMatch(nextHost)
  );
}

function canFollowAcrossDomain(
  target: URL,
  originHost: string,
  continueDomains: ContinueDomains,
  stopOnCrossDomain: boolean,
): boolean {
  return (
    !stopOnCrossDomain ||
    isEquivalentDomain(originHost, target.hostname) ||
    isContinueDomain(continueDomains, target.hostname)
  );
}

function shouldFallbackHeadToGet(response: Response): boolean {
  return !response.headers.get("location");
}

function isHtmlResponse(response: Response): boolean {
  return /\b(?:text\/html|application\/xhtml)/i.test(
    response.headers.get("content-type") ?? "",
  );
}

function canScanMetaRefresh(
  followMetaRefresh: boolean,
  response: Response,
): boolean {
  return (
    followMetaRefresh &&
    !response.headers.get("location") &&
    response.status >= 200 &&
    response.status < 300 &&
    isHtmlResponse(response)
  );
}

function getUserAgentRetryReason(
  response: Response,
  currentUrl: URL,
  userAgentType: UserAgentType | undefined,
  enforceHttpScheme: boolean,
): UserAgentRetryDetails | null {
  const location = response.headers.get("location");

  if (!location) {
    if (response.status >= 300 && response.status < 400) {
      return { reason: "missing_location_header", resolved_url: null };
    }
    return { reason: "non_redirect_status", resolved_url: null };
  }

  const parsedLocation = resolveLocationUrl(location, currentUrl);
  const resolvedUrl = parsedLocation?.toString() ?? null;

  if (!parsedLocation) {
    return { reason: "invalid_location_header", resolved_url: null };
  }

  if (parsedLocation.toString() === currentUrl.toString()) {
    return { reason: "same_url_redirect", resolved_url: resolvedUrl };
  }

  if (
    userAgentType &&
    isMobileUserAgentType(userAgentType) &&
    isAppStoreRedirectUrl(parsedLocation)
  ) {
    return {
      reason: "app_store_redirect",
      resolved_url: resolvedUrl,
    };
  }

  if (enforceHttpScheme && !isHttpOrHttps(parsedLocation)) {
    return {
      reason: "non_http_https_scheme",
      resolved_url: resolvedUrl,
    };
  }

  return null;
}

async function fetchHopWithTimeout(
  input: RequestInfo | URL,
  userAgent: string | null,
  method: HopMethod,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), env.UPSTREAM_TIMEOUT_MS);

  try {
    return await fetch(input, {
      method,
      redirect: "manual",
      headers: userAgent ? { "user-agent": userAgent } : undefined,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHopWithHeadGetFallback(
  input: string,
  userAgent: string | null,
): Promise<{ response: Response; method: HopMethod }> {
  try {
    const headResponse = await fetchHopWithTimeout(input, userAgent, "HEAD");
    if (!shouldFallbackHeadToGet(headResponse)) {
      return { response: headResponse, method: "HEAD" };
    }
    await discardBody(headResponse);
  } catch {
    // HEAD failed or timed out; retry with GET.
  }

  const getResponse = await fetchHopWithTimeout(input, userAgent, "GET");
  return { response: getResponse, method: "GET" };
}

export async function resolveUrl(
  url: NormalizedTarget,
  userAgentTypes: UserAgentType[],
  enforceHttpScheme = true,
  continueDomains: ContinueDomains,
  extractResponseBody = false,
  stopOnCrossDomain = true,
  followMetaRefresh = false,
): Promise<ResolveResult> {
  const startedAt = performance.now();
  const hops: Array<ResolveHop | ExtractionHop> = [];
  const selectedUserAgents = selectRandomUserAgents(userAgentTypes);
  const userAgentsToTry: Array<SelectedUserAgent | null> =
    selectedUserAgents.length > 0 ? selectedUserAgents : [null];
  const initialExtraction = extractEmbeddedDestination(url.target);
  let current = initialExtraction.destination;
  let embeddedUrlRule = initialExtraction.ruleId;
  // The origin is the first real destination: when the input was a wrapper
  // (e.g. l.facebook.com/l.php?u=...), traversal is bounded by the wrapped
  // site rather than the wrapper's own host.
  const originHost = current.hostname.toLowerCase();
  for (const hop of initialExtraction.hops) {
    hops.push({
      type: "extraction",
      next_url: hop.next_url,
      rule_id: hop.rule_id,
    });
  }

  let redirectsFollowed = 0;
  let status = 0;
  let userAgent: SelectedUserAgent | null = null;
  let stopReason: StopReason = "max_hops_reached";

  for (let i = 0; i < env.MAX_HOPS; i += 1) {
    const hopStartedAt = performance.now();
    let response: Response | null = null;
    let hopMethod: HopMethod = "GET";
    let scannedBody: { text: string; truncated: boolean } | null = null;
    let scannedMetaTarget: URL | null = null;
    const attemptedUserAgents: AttemptedUserAgent[] = [];

    for (let attempt = 0; attempt < userAgentsToTry.length; attempt += 1) {
      const candidateUserAgent = userAgentsToTry[attempt];
      const attemptedUserAgent: AttemptedUserAgent | null = candidateUserAgent
        ? { type: candidateUserAgent.type, value: candidateUserAgent.value }
        : null;
      if (attemptedUserAgent) attemptedUserAgents.push(attemptedUserAgent);

      try {
        const fetchResult = await fetchHopWithHeadGetFallback(
          current.toString(),
          candidateUserAgent?.value ?? null,
        );
        hopMethod = fetchResult.method;
        const candidateResponse = fetchResult.response;
        const retryDetails =
          attempt < userAgentsToTry.length - 1
            ? getUserAgentRetryReason(
                candidateResponse,
                current,
                candidateUserAgent?.type,
                enforceHttpScheme,
              )
            : null;

        // A 200 HTML page can still be a meta-refresh redirect. Scan it
        // before treating the missing Location as a reason to try the next UA.
        if (
          retryDetails?.reason === "non_redirect_status" &&
          canScanMetaRefresh(followMetaRefresh, candidateResponse)
        ) {
          const scanned = await readCappedText(
            candidateResponse,
            extractResponseBody
              ? MAX_RESPONSE_BODY_BYTES
              : META_REFRESH_SCAN_BYTES,
          );
          const metaTarget = findMetaRefreshUrl(scanned.text, current);
          if (metaTarget) {
            scannedBody = scanned;
            scannedMetaTarget = metaTarget;
            response = candidateResponse;
            userAgent = candidateUserAgent
              ? {
                  type: candidateUserAgent.type,
                  value: candidateUserAgent.value,
                }
              : null;
            break;
          }
        }

        if (retryDetails) {
          await discardBody(candidateResponse);
          if (attemptedUserAgent) {
            attemptedUserAgent.retry_reason = retryDetails.reason;
            attemptedUserAgent.resolved_url = retryDetails.resolved_url;
          }
          continue;
        }

        response = candidateResponse;
        userAgent = candidateUserAgent
          ? { type: candidateUserAgent.type, value: candidateUserAgent.value }
          : null;
        break;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          if (attempt < userAgentsToTry.length - 1) {
            if (attemptedUserAgent) {
              attemptedUserAgent.retry_reason = "upstream_timeout";
              attemptedUserAgent.resolved_url = null;
            }
            continue;
          }
          stopReason = "upstream_timeout";
          status = 504;
          userAgent = candidateUserAgent
            ? { type: candidateUserAgent.type, value: candidateUserAgent.value }
            : null;
          hops.push({
            type: "resolve",
            request: {
              url: current.toString(),
              method: hopMethod,
              user_agents:
                attemptedUserAgents.length > 0
                  ? attemptedUserAgents
                  : undefined,
            },
            next_url: null,
            status: 504,
            timing_ms: performance.now() - hopStartedAt,
          });
          break;
        }
        throw error;
      }
    }

    if (stopReason === "upstream_timeout") {
      break;
    }

    if (!response) {
      throw new Error(
        "No upstream response available after user-agent attempts",
      );
    }

    const hopTimingMs = performance.now() - hopStartedAt;
    let location = response.headers.get("location");
    let nextUrl = location
      ? (resolveLocationUrl(location, current)?.toString() ?? null)
      : null;

    // Optionally treat <meta http-equiv="refresh"> on an HTML 2xx page with no
    // Location header as a redirect.
    const scanForMetaRefresh = canScanMetaRefresh(followMetaRefresh, response);

    let hopBody: string | undefined;
    let hopBodyTruncated = false;
    let redirectType: "meta_refresh" | undefined;
    if (scannedBody) {
      if (extractResponseBody) {
        hopBody = scannedBody.text;
        hopBodyTruncated = scannedBody.truncated;
      }
      if (scannedMetaTarget) {
        location = scannedMetaTarget.toString();
        nextUrl = location;
        redirectType = "meta_refresh";
      }
    } else if (extractResponseBody || scanForMetaRefresh) {
      const { text, truncated } = await readCappedText(
        response,
        extractResponseBody ? MAX_RESPONSE_BODY_BYTES : META_REFRESH_SCAN_BYTES,
      );
      if (extractResponseBody) {
        hopBody = text;
        hopBodyTruncated = truncated;
      }
      if (scanForMetaRefresh) {
        const target = findMetaRefreshUrl(text, current);
        if (target) {
          location = target.toString();
          nextUrl = location;
          redirectType = "meta_refresh";
        }
      }
    } else {
      await discardBody(response);
    }

    status = response.status;
    hops.push({
      type: "resolve",
      request: {
        url: current.toString(),
        method: hopMethod,
        user_agents:
          attemptedUserAgents.length > 0 ? attemptedUserAgents : undefined,
      },
      next_url: nextUrl,
      ...(redirectType && { redirect_type: redirectType }),
      status: response.status,
      timing_ms: hopTimingMs,
      response: {
        headers: headersToObject(response.headers),
        ...(hopBody !== undefined && { body: hopBody }),
        ...(hopBodyTruncated && { body_truncated: true as const }),
      },
    });

    if (!location) {
      if (response.status >= 300 && response.status < 400) {
        stopReason = "missing_location_header";
      } else {
        stopReason = "non_redirect_status";
      }
      break;
    }

    if (!nextUrl) {
      stopReason = "invalid_location_header";
      break;
    }

    let next = new URL(nextUrl);

    if (next.toString() === current.toString()) {
      stopReason = "same_url_redirect";
      break;
    }

    // A link wrapper (l.facebook.com/l.php?u=..., google.com/url?q=...) is
    // never fetched when the URL it wraps is somewhere we would follow anyway.
    // Otherwise it is left as-is: traversal stops here and the final
    // extraction below reports the wrapped URL as the destination.
    const unwrapped = extractEmbeddedDestination(next);
    const isWrapper = unwrapped.hops.length > 0;
    const unwrappedFollowable =
      isWrapper &&
      canFollowAcrossDomain(
        unwrapped.destination,
        originHost,
        continueDomains,
        stopOnCrossDomain,
      );
    if (unwrappedFollowable) {
      for (const hop of unwrapped.hops) {
        hops.push({
          type: "extraction",
          next_url: hop.next_url,
          rule_id: hop.rule_id,
        });
      }
      embeddedUrlRule = unwrapped.ruleId;
      next = unwrapped.destination;
      if (next.toString() === current.toString()) {
        stopReason = "same_url_redirect";
        break;
      }
    }

    redirectsFollowed += 1;

    // Never fetch a wrapper whose wrapped destination is cross-domain (even if
    // the wrapper host itself matches originHost or continueDomains).
    if (
      (isWrapper && !unwrappedFollowable) ||
      !canFollowAcrossDomain(next, originHost, continueDomains, stopOnCrossDomain)
    ) {
      stopReason = "cross_domain_redirect";
      current = next;
      break;
    }

    current = next;
  }

  const finalExtraction = extractEmbeddedDestination(current);
  if (finalExtraction.ruleId) {
    embeddedUrlRule = finalExtraction.ruleId;
  }
  for (const hop of finalExtraction.hops) {
    hops.push({
      type: "extraction",
      next_url: hop.next_url,
      rule_id: hop.rule_id,
    });
  }

  return {
    urls: {
      input: url.raw,
      normalized: url.target.toString(),
      raw_destination: current.toString(),
      destination: finalExtraction.destination.toString(),
    },
    embedded_url_rule: embeddedUrlRule,
    user_agent: userAgent,
    stop_reason: stopReason,
    redirects_followed: redirectsFollowed,
    status,
    timing_ms: performance.now() - startedAt,
    hops,
  };
}
