import extraDomainsFile from "./extra-shortener-domains.json";
import shortenerDomainsFile from "./url-shortener-domains.json";

const BUILTIN_SHORTENER_DOMAINS = new Set([
  ...shortenerDomainsFile.domains,
  ...extraDomainsFile.domains,
]);

/**
 * Lowercases, trims, strips `*.`/leading and trailing dots, and converts
 * Unicode/IDN hostnames to ASCII Punycode so entries match `URL#hostname`.
 */
export function normalizeDomain(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^\*\./, "")
    .replace(/^\.+|\.+$/g, "");
  if (!cleaned) return null;

  try {
    const ascii = new URL(`https://${cleaned}`).hostname.replace(/\.$/, "");
    return ascii || null;
  } catch {
    return null;
  }
}

export function createContinueDomains(
  customDomains: string | null | undefined,
): Set<string> {
  const parsedCustomDomains = (customDomains?.split(",") ?? [])
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== null);
  return new Set([...BUILTIN_SHORTENER_DOMAINS, ...parsedCustomDomains]);
}

/**
 * True when `hostname` or any of its parent domains is in `continueDomains`,
 * so a listed `example.com` also covers `go.example.com`. The bare TLD is
 * never checked.
 */
export function isContinueDomain(
  continueDomains: ReadonlySet<string>,
  hostname: string,
): boolean {
  let candidate = hostname.toLowerCase().replace(/\.$/, "");
  while (candidate.includes(".")) {
    if (continueDomains.has(candidate)) return true;
    candidate = candidate.slice(candidate.indexOf(".") + 1);
  }
  return false;
}
