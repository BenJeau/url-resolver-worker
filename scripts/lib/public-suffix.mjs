// Pure helpers for IDN Punycode normalization and Mozilla Public Suffix List
// (PSL) filtering. No Node-only imports so they can be unit tested in workerd.

export const PUBLIC_SUFFIX_LIST_URL =
  "https://publicsuffix.org/list/public_suffix_list.dat";

export const MIN_PUBLIC_SUFFIXES = 1000;

/**
 * Converts a hostname (including Unicode / IDN labels) into its canonical
 * lowercase ASCII (Punycode) form, matching `new URL(...).hostname`.
 */
export function toAsciiHostname(rawHostname) {
  const cleaned = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\.+|\.+$/g, "");
  if (!cleaned || /\s/.test(cleaned)) return null;

  try {
    const parsed = new URL(`https://${cleaned}`);
    if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.port) {
      return null;
    }
    const ascii = parsed.hostname.replace(/\.$/, "");
    return ascii || null;
  } catch {
    return null;
  }
}

/**
 * Parses the ICANN section of Mozilla's `public_suffix_list.dat` into exact,
 * wildcard (`*.suffix`) and exception (`!host`) sets in ASCII Punycode form.
 */
export function parsePublicSuffixList(payload) {
  const exact = new Set();
  const wildcards = new Set();
  const exceptions = new Set();
  let inPrivateSection = false;

  for (const rawLine of payload.split(/\r?\n/)) {
    if (rawLine.includes("===BEGIN PRIVATE DOMAINS===")) {
      inPrivateSection = true;
      continue;
    }
    if (rawLine.includes("===END PRIVATE DOMAINS===")) {
      inPrivateSection = false;
      continue;
    }
    if (inPrivateSection) continue;

    const line = rawLine.trim();
    if (!line || line.startsWith("//")) continue;

    const token = line.split(/\s+/)[0];
    if (token.startsWith("!")) {
      const ascii = toAsciiHostname(token.slice(1));
      if (ascii) exceptions.add(ascii);
    } else if (token.startsWith("*.")) {
      const ascii = toAsciiHostname(token.slice(2));
      if (ascii) wildcards.add(ascii);
    } else {
      const ascii = toAsciiHostname(token);
      if (ascii) exact.add(ascii);
    }
  }

  return { exact, wildcards, exceptions };
}

/**
 * True when `hostname` is itself a TLD or ICANN public suffix (e.g. `com`,
 * `co.uk`, `gov.tw`, `x.se`, or matches a `*.suffix` wildcard rule without an
 * `!exception`). Such entries must never be added to the shortener list when
 * subdomain matching is enabled.
 */
export function isPublicSuffix(hostname, psl) {
  const ascii = toAsciiHostname(hostname);
  if (!ascii) return true;
  if (!ascii.includes(".")) return true;
  if (psl.exceptions.has(ascii)) return false;
  if (psl.exact.has(ascii)) return true;

  const firstDot = ascii.indexOf(".");
  if (firstDot !== -1 && psl.wildcards.has(ascii.slice(firstDot + 1))) {
    return true;
  }

  return false;
}
