import { describe, expect, it } from "vitest";
import userAgentPoolsFile from "../src/user-agent-pools.json";
import {
  classifyUserAgent,
  filterRecentUserAgents,
  MIN_POOL_SIZE,
} from "../scripts/lib/user-agents.mjs";
import { extractUserAgentTypes } from "../src/user-agent";

const chrome = (major: number) =>
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;

describe("classifyUserAgent", () => {
  it.each([
    [chrome(150), { family: "chrome", major: 150 }],
    [`${chrome(150)} Edg/150.0.0.0`, { family: "edge", major: 150 }],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0",
      { family: "firefox", major: 153 },
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Safari/605.1.15",
      { family: "safari", major: 26 },
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/150.0.7871.113 Mobile/15E148 Safari/604.1",
      { family: "chrome", major: 150 },
    ],
  ])("accepts %s", (userAgent, expected) => {
    expect(classifyUserAgent(userAgent)).toEqual(expected);
  });

  it.each([
    ["bare WebKit", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"],
    ["iOS webview", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148"],
    ["Android webview", "Mozilla/5.0 (Linux; Android 16; SM-S928B Build/BP4A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/150.0.7871.181 Mobile Safari/537.36"],
    ["Electron app", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) obsidian/1.12.7 Chrome/142.0.7444.265 Electron/39.8.3 Safari/537.36"],
    ["Opera", `${chrome(147)} OPR/131.0.0.0`],
    ["Yandex", `${chrome(148)} YaBrowser/26.6.0.0`],
    ["legacy Edge token", `${chrome(125)} Edge/12.246`],
    ["Google Search App", "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/430.3.945886556 Mobile/15E148 Safari/604.1"],
    ["Googlebot", "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"],
  ])("rejects %s", (_name, userAgent) => {
    expect(classifyUserAgent(userAgent)).toBeNull();
  });
});

describe("filterRecentUserAgents", () => {
  it("keeps versions within the window of the newest and drops older ones", () => {
    const kept = filterRecentUserAgents([
      chrome(160),
      chrome(158),
      chrome(157),
      chrome(156),
      chrome(120),
    ]);
    expect(kept).toEqual([chrome(160), chrome(158), chrome(157)]);
  });

  it("windows each browser family independently", () => {
    const firefox = (major: number) =>
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:${major}.0) Gecko/20100101 Firefox/${major}.0`;
    const kept = filterRecentUserAgents([chrome(160), firefox(150), firefox(100)]);
    expect(kept).toEqual([chrome(160), firefox(150)]);
  });
});

describe("generated user agent pools", () => {
  it.each(["ios", "android", "macos", "windows"] as const)(
    "%s pool only contains mainstream recent browsers",
    (type) => {
      const pool = userAgentPoolsFile.pools[type];
      expect(pool.length).toBeGreaterThanOrEqual(MIN_POOL_SIZE);
      for (const userAgent of pool) {
        expect(classifyUserAgent(userAgent)).not.toBeNull();
      }
      expect(filterRecentUserAgents(pool)).toEqual(pool);
    },
  );
});

describe("extractUserAgentTypes", () => {
  it("de-duplicates repeated types while preserving order", () => {
    const url = new URL("https://resolver.test/?user-agent=ios,android,IOS,none,android");
    expect(extractUserAgentTypes(url)).toEqual(["ios", "android", "none"]);
  });

  it("ignores unknown types", () => {
    const url = new URL("https://resolver.test/?user-agent=ios,bogus");
    expect(extractUserAgentTypes(url)).toEqual(["ios"]);
  });
});
