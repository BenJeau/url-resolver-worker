// Pure helpers used by generate-user-agent-pools.mjs (no Node-only imports so
// they can also be unit tested inside the Workers test runtime).

/** Tokens that identify embedded, spoofed or non-mainstream clients. */
const EXCLUDED_PATTERN =
  /\bwv\b|Electron|OPR\/|YaBrowser|SamsungBrowser|Edge\/|GSA\/|Vivaldi|UCBrowser|Headless|Silk\/|bot|crawl|spider|obsidian/i;

/** How many major versions behind the newest one of a family are kept. */
export const VERSION_WINDOW = { chrome: 3, edge: 3, firefox: 3, safari: 1 };

/** Smallest acceptable pool; the generator refuses to write fewer. */
export const MIN_POOL_SIZE = 3;

/**
 * Classifies a user agent as a mainstream desktop/mobile browser.
 * Returns `{ family, major }` or `null` when it is an in-app webview, an
 * embedded runtime, a spoofed legacy token, or has no recognisable browser.
 */
export function classifyUserAgent(userAgent) {
  if (EXCLUDED_PATTERN.test(userAgent)) return null;

  const firefox = userAgent.match(/Firefox\/(\d+)/);
  if (firefox) return { family: "firefox", major: Number(firefox[1]) };

  const edge = userAgent.match(/Edg(?:A|iOS)?\/(\d+)/);
  if (edge) return { family: "edge", major: Number(edge[1]) };

  const chrome = userAgent.match(/(?:Chrome|CriOS)\/(\d+)/);
  if (chrome) return { family: "chrome", major: Number(chrome[1]) };

  // Safari proper: "Version/26.5 ... Safari/605.1.15"
  const safari = userAgent.match(/Version\/(\d+)[\d.]*\b.*\bSafari\//);
  if (safari) return { family: "safari", major: Number(safari[1]) };

  return null;
}

/**
 * Keeps mainstream browsers that are within `VERSION_WINDOW` major versions of
 * the newest release of the same family in this pool.
 */
export function filterRecentUserAgents(userAgents) {
  const classified = userAgents
    .map((userAgent) => ({ userAgent, info: classifyUserAgent(userAgent) }))
    .filter((entry) => entry.info !== null);

  const newest = new Map();
  for (const { info } of classified) {
    newest.set(info.family, Math.max(newest.get(info.family) ?? 0, info.major));
  }

  return classified
    .filter(
      ({ info }) =>
        info.major >= newest.get(info.family) - VERSION_WINDOW[info.family],
    )
    .map(({ userAgent }) => userAgent);
}
