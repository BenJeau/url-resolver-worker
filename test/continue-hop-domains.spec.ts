import { describe, expect, it } from "vitest";
import {
  isPublicSuffix,
  parsePublicSuffixList,
  toAsciiHostname,
} from "../scripts/lib/public-suffix.mjs";
import extraDomainsFile from "../src/extra-shortener-domains.json";
import {
  createContinueDomains,
  isContinueDomain,
  normalizeDomain,
} from "../src/continue-hop-domains";
import shortenerDomainsFile from "../src/url-shortener-domains.json";

describe("createContinueDomains", () => {
  it("includes generated and hand-maintained domains", () => {
    const domains = createContinueDomains(null);
    expect(domains.has(shortenerDomainsFile.domains[0])).toBe(true);
    expect(domains.has("youtu.be")).toBe(true);
    expect(domains.has("vm.tiktok.com")).toBe(true);
    expect(domains.has("l.facebook.com")).toBe(true);
  });

  it("normalizes custom domains (whitespace, case, wildcard, dots)", () => {
    const domains = createContinueDomains(
      " Custom1.TEST , *.custom2.test,.custom3.test.,, ",
    );
    expect(domains.has("custom1.test")).toBe(true);
    expect(domains.has("custom2.test")).toBe(true);
    expect(domains.has("custom3.test")).toBe(true);
    expect(domains.has("")).toBe(false);
  });

  it("does not add an empty entry for an empty env var", () => {
    expect(createContinueDomains("").has("")).toBe(false);
  });
});

describe("isContinueDomain", () => {
  const domains = new Set(["short.test", "go.link.test"]);

  it("matches exact hosts and is case-insensitive", () => {
    expect(isContinueDomain(domains, "short.test")).toBe(true);
    expect(isContinueDomain(domains, "SHORT.test")).toBe(true);
    expect(isContinueDomain(domains, "short.test.")).toBe(true);
  });

  it("matches subdomains of a listed domain", () => {
    expect(isContinueDomain(domains, "www.short.test")).toBe(true);
    expect(isContinueDomain(domains, "a.b.short.test")).toBe(true);
  });

  it("does not match parents, siblings or look-alike suffixes", () => {
    expect(isContinueDomain(domains, "link.test")).toBe(false);
    expect(isContinueDomain(domains, "other.link.test")).toBe(false);
    expect(isContinueDomain(domains, "notshort.test")).toBe(false);
    expect(isContinueDomain(domains, "short.test.evil.example")).toBe(false);
  });

  it("never matches a bare TLD", () => {
    expect(isContinueDomain(new Set(["test"]), "anything.test")).toBe(false);
  });
});

describe("normalizeDomain", () => {
  it("returns null for blank input", () => {
    expect(normalizeDomain("  ")).toBeNull();
    expect(normalizeDomain("*.")).toBeNull();
  });

  it("converts Unicode/IDN domains to ASCII Punycode to match URL#hostname", () => {
    const normalized = normalizeDomain("München.test");
    expect(normalized).toBe("xn--mnchen-3ya.test");

    const domains = createContinueDomains("münchen.test");
    expect(
      isContinueDomain(domains, new URL("https://go.münchen.test/a").hostname),
    ).toBe(true);
  });
});

describe("public suffix list filtering", () => {
  const samplePsl = parsePublicSuffixList(`
// ===BEGIN ICANN DOMAINS===
com
co.uk
gov.tw
*.ck
!www.ck
bücher.de
// ===END ICANN DOMAINS===
// ===BEGIN PRIVATE DOMAINS===
ju.mp
// ===END PRIVATE DOMAINS===
`);

  it("flags bare TLDs, ICANN multi-level suffixes, wildcards and IDN suffixes", () => {
    expect(isPublicSuffix("com", samplePsl)).toBe(true);
    expect(isPublicSuffix("co.uk", samplePsl)).toBe(true);
    expect(isPublicSuffix("gov.tw", samplePsl)).toBe(true);
    expect(isPublicSuffix("anything.ck", samplePsl)).toBe(true);
    expect(isPublicSuffix("bücher.de", samplePsl)).toBe(true);
    expect(isPublicSuffix("xn--bcher-kva.de", samplePsl)).toBe(true);
  });

  it("allows normal domains, PSL exceptions and private-section entries", () => {
    expect(isPublicSuffix("bit.ly", samplePsl)).toBe(false);
    expect(isPublicSuffix("www.ck", samplePsl)).toBe(false);
    expect(isPublicSuffix("ju.mp", samplePsl)).toBe(false);
  });

  it("converts IDN hostnames to ASCII Punycode", () => {
    expect(toAsciiHostname("München.de.")).toBe("xn--mnchen-3ya.de");
  });
});

describe("generated shortener domains file", () => {
  it("contains only ASCII hostnames and excludes ICANN public suffixes", () => {
    const domains = new Set(shortenerDomainsFile.domains);
    expect(domains.has("gov.tw")).toBe(false);
    expect(domains.has("net.ms")).toBe(false);
    expect(domains.has("x.se")).toBe(false);
    for (const domain of domains) {
      expect(domain).toMatch(/^[\x00-\x7f]+$/);
    }
  });
});

describe("extra shortener domains file", () => {
  it("is lowercase, trimmed, unique and sorted", () => {
    const { domains } = extraDomainsFile;
    expect(domains.length).toBeGreaterThan(0);
    for (const domain of domains) {
      expect(domain).toBe(normalizeDomain(domain));
      expect(domain).toContain(".");
    }
    expect(new Set(domains).size).toBe(domains.length);
    expect([...domains]).toEqual([...domains].sort());
  });
});

describe("createContinueDomains two-set lookup", () => {
  it("reuses the static built-in set directly when no custom domains are set", () => {
    expect(createContinueDomains(null)).toBe(createContinueDomains(undefined));
    expect(createContinueDomains("")).toBe(createContinueDomains("  , "));
  });

  it("keeps custom domains isolated from the static set and from each other", () => {
    const a = createContinueDomains("only-a.test");
    const b = createContinueDomains("only-b.test");
    const base = createContinueDomains(null);
    expect(a.has("only-a.test")).toBe(true);
    expect(a.has("only-b.test")).toBe(false);
    expect(b.has("only-b.test")).toBe(true);
    expect(base.has("only-a.test")).toBe(false);
    expect(a.has("youtu.be")).toBe(true);
  });
});
