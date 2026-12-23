import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  filterRecentUserAgents,
  MIN_POOL_SIZE,
} from "./lib/user-agents.mjs";

const SOURCES = [
  {
    name: "microlink.io",
    url: "https://microlink.io/user-agents.json",
    extract: (payload) => {
      if (!payload || typeof payload !== "object" || !Array.isArray(payload.user)) {
        throw new Error("Invalid response payload from microlink.io");
      }
      return {
        userAgents: payload.user,
        updatedAt:
          typeof payload.updatedAt === "number" ? payload.updatedAt : null,
      };
    },
  },
  {
    name: "jnrbsn/user-agents",
    url: "https://raw.githubusercontent.com/jnrbsn/user-agents/main/user-agents.json",
    extract: (payload) => {
      if (!Array.isArray(payload)) {
        throw new Error("Invalid response payload from jnrbsn/user-agents");
      }
      return {
        userAgents: payload,
        updatedAt: null,
      };
    },
  },
];
const IOS_PATTERN = /iPhone|iPad|iPod/i;
const ANDROID_PATTERN = /Android/i;
const MAC_PATTERN = /Macintosh|Mac OS X/i;
const WINDOWS_PATTERN = /Windows NT/i;

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.resolve(scriptDir, "../src/user-agent-pools.json");

function addUnique(list, seen, userAgent) {
  if (seen.has(userAgent)) return;
  seen.add(userAgent);
  list.push(userAgent);
}

function buildPools(userAgents) {
  const pools = {
    ios: [],
    android: [],
    macos: [],
    windows: [],
  };

  const seenByType = {
    ios: new Set(),
    android: new Set(),
    macos: new Set(),
    windows: new Set(),
  };

  for (const value of userAgents) {
    if (typeof value !== "string") continue;
    const userAgent = value.trim();
    if (!userAgent) continue;

    const isIos = IOS_PATTERN.test(userAgent);
    const isAndroid = ANDROID_PATTERN.test(userAgent);
    const isMac = MAC_PATTERN.test(userAgent);
    const isWindows = WINDOWS_PATTERN.test(userAgent);

    if (isIos) addUnique(pools.ios, seenByType.ios, userAgent);
    if (isAndroid) addUnique(pools.android, seenByType.android, userAgent);
    if (isWindows) addUnique(pools.windows, seenByType.windows, userAgent);
    if (isMac && !isIos) addUnique(pools.macos, seenByType.macos, userAgent);
  }

  // Drop webviews, embedded runtimes and stale browser versions: a UA that
  // looks unusual is more likely to be served a degraded page or blocked.
  for (const type of Object.keys(pools)) {
    pools[type] = filterRecentUserAgents(pools[type]);
    if (pools[type].length < MIN_POOL_SIZE) {
      throw new Error(
        `Only ${pools[type].length} recent ${type} user agents found (need at least ${MIN_POOL_SIZE}); refusing to overwrite the pools`,
      );
    }
  }

  return pools;
}

async function fetchSource(source) {
  const response = await fetch(source.url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${source.name} (${source.url}: ${response.status})`,
    );
  }

  const data = await response.json();
  const { userAgents, updatedAt } = source.extract(data);
  if (userAgents.length === 0) {
    throw new Error(`${source.name} returned 0 user agents`);
  }

  return {
    name: source.name,
    url: source.url,
    updated_at: updatedAt,
    user_agents: userAgents.length,
    userAgents,
  };
}

async function main() {
  const allUserAgents = [];
  const sources = [];

  for (const source of SOURCES) {
    const result = await fetchSource(source);
    allUserAgents.push(...result.userAgents);
    sources.push({
      name: result.name,
      url: result.url,
      user_agents: result.user_agents,
      ...(result.updated_at !== null && { updated_at: result.updated_at }),
    });
  }

  const pools = buildPools(allUserAgents);

  const payload = {
    generated_at: new Date().toISOString(),
    total_source_user_agents: allUserAgents.length,
    sources,
    pools,
  };

  await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  console.log(`Wrote ${outputPath}`);
  console.log(
    `ios=${pools.ios.length} android=${pools.android.length} macos=${pools.macos.length} windows=${pools.windows.length}`,
  );
}

main().catch((error) => {
  console.error(
    error instanceof Error
      ? error.message
      : "Failed to generate user-agent pools",
  );
  process.exit(1);
});
