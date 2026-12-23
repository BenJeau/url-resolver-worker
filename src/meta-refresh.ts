/** How much of an HTML response is scanned for a meta refresh tag. */
export const META_REFRESH_SCAN_BYTES = 64 * 1024;

/** Longer delays are treated as periodic page reloads, not redirects. */
const MAX_META_REFRESH_DELAY_SECONDS = 10;

const META_TAG_PATTERN = /<meta\b[^>]*>/gi;
const HTTP_EQUIV_REFRESH = /\bhttp-equiv\s*=\s*(?:"\s*refresh\s*"|'\s*refresh\s*'|refresh\b)/i;
const CONTENT_ATTRIBUTE = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
// "0; url=https://x", "0;URL='https://x'", "5, https://x", "0;https://x"
const REFRESH_CONTENT = /^\s*(\d+(?:\.\d+)?)\s*[;,]?\s*(?:url\s*=\s*)?(?:"([^"]*)"|'([^']*)'|(.*?))\s*$/i;

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&#x2f;/gi, "/")
    .replace(/&#0*38;/g, "&");
}

/**
 * Finds `<meta http-equiv="refresh" content="N; url=...">` in an HTML
 * document and returns the absolute http(s) target, or `null` when there is
 * none (or the delay is too long to be a redirect).
 */
export function findMetaRefreshUrl(html: string, base: URL): URL | null {
  const markup = html.replace(/<!--[\s\S]*?-->/g, "");
  for (const tag of markup.matchAll(META_TAG_PATTERN)) {
    if (!HTTP_EQUIV_REFRESH.test(tag[0])) continue;

    const attribute = tag[0].match(CONTENT_ATTRIBUTE);
    const content = decodeBasicEntities(
      attribute?.[1] ?? attribute?.[2] ?? attribute?.[3] ?? "",
    );
    const parsed = content.match(REFRESH_CONTENT);
    if (!parsed) continue;

    const delay = Number(parsed[1]);
    const target = (parsed[2] ?? parsed[3] ?? parsed[4] ?? "").trim();
    if (!target || delay > MAX_META_REFRESH_DELAY_SECONDS) continue;

    try {
      const resolved = new URL(target, base);
      if (resolved.protocol === "http:" || resolved.protocol === "https:") {
        return resolved;
      }
    } catch {
      // Unparseable target; keep looking at later tags.
    }
  }
  return null;
}
