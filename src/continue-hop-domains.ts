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

export type ContinueDomains = {
  has(domain: string): boolean;
};

/**
 * Returns a lookup over the static built-in shortener set plus any custom
 * domains from `env.CONTINUE_HOP_DOMAINS`, without copying the ~10k built-in
 * entries on every request.
 */
export function createContinueDomains(
  customDomains: string | null | undefined,
): ContinueDomains {
  const parsedCustomDomains = (customDomains?.split(",") ?? [])
    .map(normalizeDomain)
    .filter((domain): domain is string => domain !== null);

  if (parsedCustomDomains.length === 0) {
    return BUILTIN_SHORTENER_DOMAINS;
  }

  const customSet = new Set(parsedCustomDomains);
  return {
    has: (domain) =>
      BUILTIN_SHORTENER_DOMAINS.has(domain) || customSet.has(domain),
  };
}

/**
 * True when `hostname` or any of its parent domains is in `continueDomains`,
 * so a listed `example.com` also covers `go.example.com`. The bare TLD is
 * never checked.
 */
export function isContinueDomain(
  continueDomains: ContinueDomains,
  hostname: string,
): boolean {
  let candidate = hostname.toLowerCase().replace(/\.$/, "");
  while (candidate.includes(".")) {
    if (continueDomains.has(candidate)) return true;
    candidate = candidate.slice(candidate.indexOf(".") + 1);
  }
  return false;
}
