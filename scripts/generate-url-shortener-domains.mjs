import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isPublicSuffix,
  MIN_PUBLIC_SUFFIXES,
  parsePublicSuffixList,
  PUBLIC_SUFFIX_LIST_URL,
  toAsciiHostname,
} from "./lib/public-suffix.mjs";

// Every source is merged (union) into one list. The goal is to recognise as
// many URL shorteners / link redirectors as possible, so coverage beats
// precision here. Hand-maintained additions live in
// `src/extra-shortener-domains.json` and are merged at runtime.
const SOURCES = [
  {
    name: "PeterDaveHello/url-shorteners",
    url: "https://raw.githubusercontent.com/PeterDaveHello/url-shorteners/master/list",
    license: "CC-BY-SA-4.0",
    minDomains: 1000,
  },
  {
    name: "hagezi/dns-blocklists (urlshortener)",
    url: "https://raw.githubusercontent.com/hagezi/dns-blocklists/refs/heads/main/wildcard/urlshortener-onlydomains.txt",
    license: "GPL-3.0",
    minDomains: 5000,
  },
  {
    name: "sambokai/ShortURL-Services-List",
    url: "https://raw.githubusercontent.com/sambokai/ShortURL-Services-List/master/shorturl-services-list.csv",
    license: "MIT",
    minDomains: 300,
  },
];

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.resolve(scriptDir, "../src/url-shortener-domains.json");

const ASCII_DOMAIN_PATTERN =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

/**
 * Accepts the line formats found in public lists: plain domains, `*.domain`
 * wildcards, hosts-file lines (`0.0.0.0 domain`), CSV rows with trailing
 * commas, URLs, and Unicode/IDN hostnames. Returns a canonical lowercase
 * ASCII (Punycode) hostname or null.
 */
export function normalizeDomain(rawLine) {
  let value = rawLine.split(/[#!]/)[0].trim().toLowerCase();
  if (!value) return null;

  // Hosts-file format: "<ip> <domain>"
  const hostsMatch = value.match(/^(?:\d{1,3}(?:\.\d{1,3}){3}|::1?)\s+(\S+)/);
  if (hostsMatch) value = hostsMatch[1];

  value = value.split(",")[0].trim();
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.split(/[/?#:]/)[0];
  value = value.replace(/^\*\./, "").replace(/^\.+|\.+$/g, "");

  const ascii = toAsciiHostname(value);
  if (!ascii || !ASCII_DOMAIN_PATTERN.test(ascii)) return null;
  // Skip raw IPv4 addresses and the CSV header row.
  if (/^\d+(?:\.\d+){3}$/.test(ascii)) return null;
  return ascii;
}

export function parseDomains(payload) {
  const domains = new Set();
  for (const line of payload.split(/\r?\n/)) {
    const domain = normalizeDomain(line);
    if (domain) domains.add(domain);
  }
  return domains;
}

async function fetchPublicSuffixList() {
  const response = await fetch(PUBLIC_SUFFIX_LIST_URL);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch Mozilla Public Suffix List ${PUBLIC_SUFFIX_LIST_URL} (${response.status})`,
    );
  }

  const psl = parsePublicSuffixList(await response.text());
  if (psl.exact.size < MIN_PUBLIC_SUFFIXES) {
    throw new Error(
      `Mozilla Public Suffix List returned only ${psl.exact.size} ICANN suffixes (expected at least ${MIN_PUBLIC_SUFFIXES}); refusing to overwrite the list`,
    );
  }
  return psl;
}

async function fetchSource(source, psl) {
  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${source.name} ${source.url} (${response.status})`,
    );
  }

  const rawDomains = parseDomains(await response.text());
  const domains = new Set();
  const skippedPublicSuffixes = [];
  for (const domain of rawDomains) {
    if (isPublicSuffix(domain, psl)) {
      skippedPublicSuffixes.push(domain);
      continue;
    }
    domains.add(domain);
  }

  if (domains.size < source.minDomains) {
    throw new Error(
      `${source.name} returned only ${domains.size} domains (expected at least ${source.minDomains}); refusing to overwrite the list`,
    );
  }
  return { domains, skippedPublicSuffixes };
}

async function main() {
  const psl = await fetchPublicSuffixList();
  console.log(
    `Mozilla Public Suffix List: ${psl.exact.size} exact, ${psl.wildcards.size} wildcard ICANN rules`,
  );

  const merged = new Set();
  const sources = [];

  for (const source of SOURCES) {
    const { domains, skippedPublicSuffixes } = await fetchSource(source, psl);
    const unique = [...domains].filter((domain) => !merged.has(domain)).length;
    for (const domain of domains) merged.add(domain);
    sources.push({
      name: source.name,
      url: source.url,
      license: source.license,
      domains: domains.size,
      unique_domains: unique,
    });
    const skippedNote =
      skippedPublicSuffixes.length > 0
        ? ` (skipped ${skippedPublicSuffixes.length} public suffixes: ${skippedPublicSuffixes.join(", ")})`
        : "";
    console.log(
      `${source.name}: ${domains.size} domains (+${unique} new)${skippedNote}`,
    );
  }

  const domains = [...merged].sort();
  const payload = {
    generated_at: new Date().toISOString(),
    total_domains: domains.length,
    sources,
    domains,
  };

  await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  console.log(`Wrote ${outputPath}`);
  console.log(`domains=${domains.length}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
