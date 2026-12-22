import { describe, expect, it } from "vitest";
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
