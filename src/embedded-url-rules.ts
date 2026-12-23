export type EmbeddedCandidateSource =
  | {
      type: "query_param";
      keys: string[];
    }
  | {
      /** Query parameter holding a base64/base64url encoded URL (e.g. Bing). */
      type: "query_param_base64";
      keys: string[];
      /** Marker preceding the base64 payload, e.g. Bing's `a1`. */
      prefix?: string;
    }
  | {
      type: "path_prefix";
      prefix: string;
    }
  | {
      /**
       * First capture group of `pattern` applied to `pathname + search`, so
       * destinations that contain `?` are not truncated by URL parsing.
       */
      type: "path_regex";
      pattern: RegExp;
    }
  | {
      /** Last non-empty path segment (e.g. Cisco secure-web wrappers). */
      type: "path_last_segment";
    }
  | {
      /** Proofpoint URL Defense v2: `u=` uses `-` for `%` and `_` for `/`. */
      type: "proofpoint_v2";
    }
  | {
      /** Proofpoint URL Defense v3, including `*` / `**X` restoration. */
      type: "proofpoint_v3";
    };

export type EmbeddedHostMatcher = {
  equals?: string[];
  suffix?: string[];
  includes?: string[];
  regex?: RegExp;
};

export type EmbeddedPathMatcher = {
  equals?: string[];
  startsWith?: string[];
};

export type EmbeddedRedirectRule = {
  id: string;
  host?: EmbeddedHostMatcher;
  path?: EmbeddedPathMatcher;
  candidate_sources: EmbeddedCandidateSource[];
};

/** google.com, google.co.uk, google.com.au, www.google.de, ... */
const GOOGLE_HOST = /(^|\.)google\.(?:com?\.)?[a-z]{2,3}$/;

export const embeddedRedirectRules: EmbeddedRedirectRule[] = [
  {
    id: "google-url",
    host: { regex: GOOGLE_HOST },
    path: { equals: ["/url"] },
    candidate_sources: [{ type: "query_param", keys: ["url", "q"] }],
  },
  {
    id: "google-additnow",
    host: { equals: ["apis.google.com"] },
    path: { equals: ["/additnow/l"] },
    candidate_sources: [{ type: "query_param", keys: ["__lu"] }],
  },
  {
    id: "google-adurl",
    host: { regex: GOOGLE_HOST },
    candidate_sources: [{ type: "query_param", keys: ["adurl"] }],
  },
  {
    id: "google-amp-path",
    host: { regex: GOOGLE_HOST },
    path: { startsWith: ["/amp/s/"] },
    candidate_sources: [{ type: "path_prefix", prefix: "/amp/s/" }],
  },
  {
    id: "google-amp-path-no-s",
    host: { regex: GOOGLE_HOST },
    path: { startsWith: ["/amp/"] },
    candidate_sources: [{ type: "path_prefix", prefix: "/amp/" }],
  },
  {
    id: "youtube-redirect",
    host: { suffix: ["youtube.com"] },
    path: { startsWith: ["/redirect"] },
    candidate_sources: [{ type: "query_param", keys: ["q", "url"] }],
  },
  {
    id: "facebook-lphp",
    host: { regex: /^l[a-z]?\.facebook\.com$/ },
    path: { equals: ["/l.php"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "facebook-flx-warn",
    host: { equals: ["m.facebook.com", "www.facebook.com"] },
    path: { equals: ["/flx/warn", "/flx/warn/"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "telegram-iv",
    host: { equals: ["t.me"] },
    path: { equals: ["/iv"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "instagram-linkshim",
    host: { equals: ["l.instagram.com"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "instagram-accounts-login",
    host: { suffix: ["instagram.com"] },
    path: { startsWith: ["/accounts/login"] },
    candidate_sources: [{ type: "query_param", keys: ["next"] }],
  },
  {
    id: "duckduckgo-l",
    host: { equals: ["duckduckgo.com"] },
    path: { startsWith: ["/l/"] },
    candidate_sources: [{ type: "query_param", keys: ["uddg"] }],
  },
  {
    id: "reddit-out",
    host: { equals: ["out.reddit.com", "click.redditmail.com"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "linkedin-redir",
    host: { suffix: ["linkedin.com"] },
    path: { startsWith: ["/redir/redirect"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "twitter-redirect",
    host: { suffix: ["twitter.com", "x.com"] },
    path: { equals: ["/i/redirect"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "twitter-unsafe-link-warning",
    host: { suffix: ["twitter.com", "x.com"] },
    path: { equals: ["/safety/unsafe_link_warning"] },
    candidate_sources: [{ type: "query_param", keys: ["unsafe_link"] }],
  },
  {
    id: "viglink-redirect",
    host: { equals: ["redirect.viglink.com"] },
    path: { startsWith: ["/"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },

  {
    id: "google-ads-click",
    host: {
      suffix: ["googleadservices.com", "doubleclick.net"],
    },
    candidate_sources: [{ type: "query_param", keys: ["adurl"] }],
  },
  {
    id: "amp-cache",
    host: { suffix: ["cdn.ampproject.org"] },
    path: { startsWith: ["/c/s/", "/v/s/", "/c/", "/v/"] },
    candidate_sources: [
      { type: "path_prefix", prefix: "/c/s/" },
      { type: "path_prefix", prefix: "/v/s/" },
      { type: "path_prefix", prefix: "/c/" },
      { type: "path_prefix", prefix: "/v/" },
    ],
  },
  {
    id: "facebook-lphp-www",
    host: { suffix: ["facebook.com"] },
    path: { equals: ["/l.php"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "meta-linkshim",
    host: {
      regex: /^l\.(?:messenger\.com|threads\.(?:net|com))$/,
    },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "linkedin-safety-go",
    host: { suffix: ["linkedin.com"] },
    path: { startsWith: ["/safety/go"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "microsoft-safelinks",
    host: {
      suffix: [
        "safelinks.protection.outlook.com",
        "safelinks.protection.office365.us",
        "safelinks.protection.partner.outlook.cn",
        "safelinks.protection.apps.mil",
      ],
    },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "teams-safelinks",
    host: {
      equals: [
        "statics.teams.cdn.office.net",
        "statics.teams.microsoft.com",
        "teams.public.onecdn.static.microsoft",
      ],
    },
    path: { startsWith: ["/evergreen-assets/safelinks/"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "outlook-owa-safelink",
    host: { suffix: ["outlook.office.com", "outlook.office365.com"] },
    path: { equals: ["/mail/safelink.html"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "proofpoint-v2",
    host: {
      suffix: ["urldefense.proofpoint.com", "urldefense.com", "urldefense.us"],
    },
    path: { startsWith: ["/v2/url"] },
    candidate_sources: [{ type: "proofpoint_v2" }],
  },
  {
    id: "proofpoint-v1",
    host: {
      suffix: ["urldefense.proofpoint.com", "urldefense.com", "urldefense.us"],
    },
    path: { startsWith: ["/v1/url"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "proofpoint-v3",
    host: {
      suffix: ["urldefense.com", "urldefense.us", "urldefense.proofpoint.com"],
    },
    path: { startsWith: ["/v3/"] },
    candidate_sources: [{ type: "proofpoint_v3" }],
  },
  {
    id: "cisco-secure-web",
    host: { equals: ["secure-web.cisco.com"] },
    candidate_sources: [{ type: "path_last_segment" }],
  },
  {
    id: "barracuda-linkprotect",
    host: { equals: ["linkprotect.cudasvc.com"] },
    path: { startsWith: ["/url"] },
    candidate_sources: [
      { type: "query_param", keys: ["a"] },
      { type: "query_param_base64", keys: ["a"] },
    ],
  },
  {
    id: "sophos-protection",
    host: { suffix: ["protection.sophos.com"] },
    candidate_sources: [{ type: "query_param_base64", keys: ["u"] }],
  },
  {
    id: "trendmicro-clicktime",
    host: { suffix: ["trendmicro.com"] },
    path: { startsWith: ["/wis/clicktime/"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "fireeye-protect",
    host: { suffix: ["fireeye.com", "trellix.com"] },
    path: { startsWith: ["/url"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "symantec-clicktime",
    host: { suffix: ["clicktime.symantec.com"] },
    candidate_sources: [{ type: "query_param", keys: ["u"] }],
  },
  {
    id: "checkpoint-v2",
    host: { equals: ["protect.checkpoint.com", "url.checkpoint.click"] },
    path: { startsWith: ["/v2/"] },
    candidate_sources: [
      { type: "path_regex", pattern: /___((?:https?:\/\/).+?)___/ },
    ],
  },
  {
    id: "amazon-ses-awstrack",
    host: { suffix: ["awstrack.me"] },
    path: { startsWith: ["/L0/"] },
    candidate_sources: [{ type: "path_regex", pattern: /\/L0\/([^/]+)/ }],
  },
  {
    id: "slack-redir",
    host: { equals: ["slack-redir.net"] },
    path: { startsWith: ["/link"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "steam-linkfilter",
    host: { equals: ["steamcommunity.com"] },
    path: { startsWith: ["/linkfilter"] },
    candidate_sources: [{ type: "query_param", keys: ["u", "url"] }],
  },
  {
    id: "vk-away",
    host: { suffix: ["vk.com"] },
    path: { startsWith: ["/away.php"] },
    candidate_sources: [{ type: "query_param", keys: ["to"] }],
  },
  {
    id: "tiktok-link",
    host: { suffix: ["tiktok.com"] },
    path: { startsWith: ["/link/v2"] },
    candidate_sources: [{ type: "query_param", keys: ["target"] }],
  },
  {
    id: "bing-ck",
    host: { suffix: ["bing.com"] },
    path: { startsWith: ["/ck/a"] },
    candidate_sources: [
      { type: "query_param_base64", keys: ["u"], prefix: "a1" },
    ],
  },
  {
    id: "yahoo-search-redirect",
    host: { suffix: ["search.yahoo.com"] },
    candidate_sources: [{ type: "path_regex", pattern: /\/RU=([^/]+)/ }],
  },
  {
    id: "rakuten-linksynergy",
    host: { suffix: ["linksynergy.com"] },
    candidate_sources: [{ type: "query_param", keys: ["murl"] }],
  },
  {
    id: "awin-cread",
    host: { suffix: ["awin1.com"] },
    candidate_sources: [{ type: "query_param", keys: ["ued"] }],
  },
  {
    id: "shareasale-redirect",
    host: { suffix: ["shareasale.com"] },
    path: { startsWith: ["/r.cfm"] },
    candidate_sources: [{ type: "query_param", keys: ["urllink"] }],
  },
  {
    id: "skimlinks-redirect",
    host: { equals: ["go.skimresources.com", "go.redirectingat.com"] },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
  {
    id: "cj-click",
    host: {
      suffix: ["anrdoezrs.net", "jdoqocy.com", "tkqlhce.com", "dpbolvw.net"],
    },
    candidate_sources: [{ type: "query_param", keys: ["url"] }],
  },
];
