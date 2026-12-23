import userAgentPoolsFile from "../src/user-agent-pools.json";
import shortenerDomainsFile from "../src/url-shortener-domains.json";
import { createContinueDomains } from "../src/continue-hop-domains";
import { getCorsHeaders } from "../src/cors";
import { USER_AGENT_HEADER_TYPES, type UserAgentType } from "../src/user-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SELF } from "cloudflare:test";

type UpstreamHandler = (request: Request) => Response | Promise<Response>;
type ResolveHopPayload = {
  type: "resolve";
  request: {
    url: string;
    method?: "HEAD" | "GET";
    user_agents?: Array<{
      type: UserAgentType;
      value: string | null;
      retry_reason?:
        | "app_store_redirect"
        | "non_http_https_scheme"
        | "non_redirect_status"
        | "missing_location_header"
        | "invalid_location_header"
        | "same_url_redirect"
        | "upstream_timeout";
      resolved_url?: string | null;
    }>;
  };
  next_url: string | null;
  status: number;
  timing_ms?: number;
  response?: {
    headers: Record<string, string>;
    body?: string;
  };
};

type ResolvePayload = {
  urls: {
    input: string;
    normalized: string;
    raw_destination: string;
    destination: string;
  };
  embedded_url_rule: string | null;
  user_agent: { type: UserAgentType; value: string | null } | null;
  stop_reason: string;
  redirects_followed: number;
  status: number;
  hops: Array<
    | ResolveHopPayload
    | {
        type: "extraction";
        next_url: string;
        rule_id: string;
      }
  >;
  worker: { ip: string | null };
};

const userAgentPools = userAgentPoolsFile.pools as Record<
  Exclude<UserAgentType, "none">,
  string[]
>;
const builtInContinueDomains = shortenerDomainsFile.domains as string[];

function installUpstreamMock(routes: Record<string, UpstreamHandler>) {
  const handlers = new Map<string, UpstreamHandler>(
    Object.entries(routes).map(([url, handler]) => [
      new URL(url).toString(),
      handler,
    ]),
  );

  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request =
        input instanceof Request
          ? init
            ? new Request(input, init)
            : input
          : new Request(input, init);
      const normalizedUrl = new URL(request.url).toString();
      const handler = handlers.get(normalizedUrl);
      if (!handler) {
        throw new Error(
          `Unexpected upstream fetch: ${request.method} ${normalizedUrl}`,
        );
      }
      const response = await handler(request);
      if (request.method === "HEAD" && !response.headers.get("location")) {
        return new Response(null, { status: 405, headers: response.headers });
      }
      return response;
    },
  );

  vi.stubGlobal("fetch", fetchMock as typeof fetch);
  return fetchMock;
}

function firstResolveHop(payload: ResolvePayload) {
  return payload.hops.find((hop) => hop.type === "resolve");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("getCorsHeaders", () => {
  function req(origin?: string): Request {
    const headers: HeadersInit = origin ? { origin } : {};
    return new Request("https://resolver.test/", { headers });
  }

  it("returns null when corsOrigins is empty", () => {
    expect(getCorsHeaders(req("https://caller.example"), "")).toBeNull();
  });

  it("returns null when corsOrigins is null", () => {
    expect(getCorsHeaders(req("https://caller.example"), null)).toBeNull();
  });

  it("returns null when corsOrigins is undefined", () => {
    expect(getCorsHeaders(req("https://caller.example"), undefined)).toBeNull();
  });

  it("returns null when request has no Origin header", () => {
    expect(getCorsHeaders(req(), "*")).toBeNull();
  });

  it("returns wildcard header for '*' origins", () => {
    const headers = getCorsHeaders(req("https://caller.example"), "*");
    expect(headers).not.toBeNull();
    expect(headers!["access-control-allow-origin"]).toBe("*");
    expect(headers!["vary"]).toBeUndefined();
  });

  it("reflects the matching origin for an explicit list", () => {
    const headers = getCorsHeaders(
      req("https://caller.example"),
      "https://caller.example,https://other.example",
    );
    expect(headers).not.toBeNull();
    expect(headers!["access-control-allow-origin"]).toBe(
      "https://caller.example",
    );
    expect(headers!["vary"]).toBe("Origin");
  });

  it("returns null when the origin is not in the explicit list", () => {
    const headers = getCorsHeaders(
      req("https://unknown.example"),
      "https://caller.example",
    );
    expect(headers).toBeNull();
  });

  it("trims whitespace around origins in the list", () => {
    const headers = getCorsHeaders(
      req("https://caller.example"),
      " https://caller.example , https://other.example ",
    );
    expect(headers).not.toBeNull();
    expect(headers!["access-control-allow-origin"]).toBe(
      "https://caller.example",
    );
  });

  it("exposes GET and POST in access-control-allow-methods", () => {
    const headers = getCorsHeaders(req("https://caller.example"), "*");
    expect(headers!["access-control-allow-methods"]).toBe("GET, POST");
  });

  it("exposes Content-Type in access-control-allow-headers", () => {
    const headers = getCorsHeaders(req("https://caller.example"), "*");
    expect(headers!["access-control-allow-headers"]).toBe("Content-Type");
  });
});

describe("url-resolver worker", () => {
  it("returns 400 when url input is missing", async () => {
    const response = await SELF.fetch("https://resolver.test/", {
      method: "POST",
      body: "",
    });
    const payload = await response.json<{ error: string }>();

    expect(response.status).toBe(400);
    expect(payload.error).toContain("Provide a valid URL");
  });

  it("serves the web UI at the root path", async () => {
    const response = await SELF.fetch("https://resolver.test/", {
      headers: { Accept: "text/html" },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("serves vendor and font assets", async () => {
    const vendor = await SELF.fetch(
      "https://resolver.test/vendor/prism/prism.min.js",
      { headers: { Accept: "*/*" } },
    );
    const fonts = await SELF.fetch("https://resolver.test/fonts/fonts.css", {
      headers: { Accept: "text/css,*/*;q=0.1" },
    });

    expect(vendor.status).toBe(200);
    expect(vendor.headers.get("content-type")).toContain("javascript");
    expect(fonts.status).toBe(200);
    expect(fonts.headers.get("content-type")).toContain("css");
  });

  describe("request method and input source", () => {
    it("uses querystring url for GET requests", async () => {
      const fetchMock = installUpstreamMock({
        "https://from-query.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=from-query.test",
        { method: "GET" },
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.input).toBe("from-query.test");
      expect(payload.urls.normalized).toBe("https://from-query.test/");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("uses plain text body url for POST requests", async () => {
      const fetchMock = installUpstreamMock({
        "https://from-post.test/path": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch("https://resolver.test/", {
        method: "POST",
        body: "from-post.test/path",
      });
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.input).toBe("from-post.test/path");
      expect(payload.urls.normalized).toBe("https://from-post.test/path");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      "http://",
      "https://",
      "http://exa mple.com",
      "ftp://example.com/file",
      "javascript://example.com/%0Aalert(1)",
      "mailto:someone@example.com",
      "https://[invalid",
    ])("returns 400 instead of throwing for invalid url %j", async (input) => {
      const fetchMock = installUpstreamMock({});

      const get = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent(input)}`,
      );
      const post = await SELF.fetch("https://resolver.test/", {
        method: "POST",
        body: input,
      });

      for (const response of [get, post]) {
        const payload = await response.json<{ error: string }>();
        expect(response.status).toBe(400);
        expect(payload.error).toContain("Provide a valid URL");
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    describe("unencoded url query parameter", () => {
      async function resolve(query: string) {
        const response = await SELF.fetch(`https://resolver.test/?${query}`);
        return response.json<ResolvePayload>();
      }

      it("keeps the query string of an unencoded target URL", async () => {
        const fetchMock = installUpstreamMock({
          "https://a.test/p?x=1&y=2&z=3": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve("url=https://a.test/p?x=1&y=2&z=3");

        expect(payload.urls.normalized).toBe("https://a.test/p?x=1&y=2&z=3");
        expect(fetchMock).toHaveBeenCalled();
      });

      it("stops re-attaching at the first resolver option", async () => {
        installUpstreamMock({
          "https://a.test/p?x=1&y=2": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          "url=https://a.test/p?x=1&y=2&user-agent=ios&extract-response-body=true",
        );

        expect(payload.urls.normalized).toBe("https://a.test/p?x=1&y=2");
        expect(payload.user_agent?.type).toBe("ios");
      });

      it("works when options come before the url", async () => {
        installUpstreamMock({
          "https://a.test/p?x=1&y=2": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          "user-agent=android&url=https://a.test/p?x=1&y=2",
        );

        expect(payload.urls.normalized).toBe("https://a.test/p?x=1&y=2");
        expect(payload.user_agent?.type).toBe("android");
      });

      it("does not turn + into a space in unencoded URLs", async () => {
        installUpstreamMock({
          "https://a.test/search?q=a+b": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve("url=https://a.test/search?q=a+b");

        expect(payload.urls.normalized).toBe("https://a.test/search?q=a+b");
      });

      it("does not re-attach extra params to a percent-encoded url", async () => {
        installUpstreamMock({
          "https://a.test/p?x=1": () => new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          `url=${encodeURIComponent("https://a.test/p?x=1")}&utm_source=ignored`,
        );

        expect(payload.urls.normalized).toBe("https://a.test/p?x=1");
      });

      it("decodes a percent-encoded url as before", async () => {
        installUpstreamMock({
          "https://a.test/a%20b?q=a+b": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          `url=${encodeURIComponent("https://a.test/a%20b?q=a+b")}`,
        );

        expect(payload.urls.normalized).toBe("https://a.test/a%20b?q=a+b");
      });

      it("does not re-attach later params to a path-only unencoded url", async () => {
        installUpstreamMock({
          "https://a.test/path": () => new Response("ok", { status: 200 }),
        });

        const payload = await resolve("url=https://a.test/path&_=123");

        expect(payload.urls.normalized).toBe("https://a.test/path");
      });

      it("preserves + in a path-only unencoded url", async () => {
        installUpstreamMock({
          "https://a.test/a+b": () => new Response("ok", { status: 200 }),
        });

        const payload = await resolve("url=https://a.test/a+b");

        expect(payload.urls.normalized).toBe("https://a.test/a+b");
      });

      it("keeps a nested url= inside an unencoded wrapper target", async () => {
        installUpstreamMock({
          "https://www.google.com/url?sa=t&url=https://dest.test/page": () =>
            new Response("ok", { status: 200 }),
          "https://dest.test/page": () => new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          "url=https://www.google.com/url?sa=t&url=https://dest.test/page",
        );

        expect(payload.urls.normalized).toBe(
          "https://www.google.com/url?sa=t&url=https://dest.test/page",
        );
      });

      it("stops re-attaching at follow-meta-refresh", async () => {
        installUpstreamMock({
          "https://a.test/p?x=1&y=2": () =>
            new Response("ok", { status: 200 }),
        });

        const payload = await resolve(
          "url=https://a.test/p?x=1&y=2&follow-meta-refresh=true",
        );

        expect(payload.urls.normalized).toBe("https://a.test/p?x=1&y=2");
      });
    });

    it("accepts an uppercase http(s) scheme", async () => {
      installUpstreamMock({
        "https://upper.test/Path": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent("HTTPS://upper.test/Path")}`,
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.normalized).toBe("https://upper.test/Path");
    });

    it("returns 413 for oversized POST bodies and URLs", async () => {
      const fetchMock = installUpstreamMock({});
      const huge = `https://example.test/${"a".repeat(32 * 1024 + 500)}`;

      const post = await SELF.fetch("https://resolver.test/", {
        method: "POST",
        body: huge,
      });
      const get = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent(huge)}`,
      );

      expect(post.status).toBe(413);
      expect(get.status).toBe(413);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each(["PATCH", "PUT", "DELETE"] as const)(
      "returns 405 for unsupported %s requests",
      async (method) => {
        const response = await SELF.fetch(
          "https://resolver.test/?url=should-not-run.test",
          { method },
        );
        const payload = await response.json<{ error: string }>();

        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET, POST");
        expect(payload.error).toContain("Only GET and POST are supported");
      },
    );

    it("returns 405 for OPTIONS when CORS_ORIGINS is not configured", async () => {
      const response = await SELF.fetch(
        "https://resolver.test/?url=should-not-run.test",
        {
          method: "OPTIONS",
          headers: { origin: "https://caller.example" },
        },
      );
      const payload = await response.json<{ error: string }>();

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST");
      expect(payload.error).toContain("Only GET and POST are supported");
    });

    it("does not add CORS headers to responses when CORS_ORIGINS is not configured", async () => {
      installUpstreamMock({
        "https://no-cors.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=no-cors.test",
        { headers: { origin: "https://caller.example" } },
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    });
  });

  describe("embedded redirect extraction", () => {
    it("extracts google /url destination before resolving", async () => {
      const fetchMock = installUpstreamMock({
        "https://destination.test/final": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=https%3A%2F%2Fwww.google.com%2Furl%3Fq%3Dhttps%253A%252F%252Fdestination.test%252Ffinal",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.destination).toBe("https://destination.test/final");
      expect(payload.urls.raw_destination).toBe(
        "https://destination.test/final",
      );
      expect(payload.embedded_url_rule).toBe("google-url");
      expect(firstResolveHop(payload)?.request?.url).toBe(
        "https://destination.test/final",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("extracts youtube redirect destination before resolving", async () => {
      const fetchMock = installUpstreamMock({
        "https://destination.test/youtube": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=https%3A%2F%2Fwww.youtube.com%2Fredirect%3Fq%3Dhttps%253A%252F%252Fdestination.test%252Fyoutube",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.destination).toBe("https://destination.test/youtube");
      expect(firstResolveHop(payload)?.request?.url).toBe(
        "https://destination.test/youtube",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("extracts facebook l.php destination before resolving", async () => {
      const fetchMock = installUpstreamMock({
        "https://destination.test/facebook": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=https%3A%2F%2Fl.facebook.com%2Fl.php%3Fu%3Dhttps%253A%252F%252Fdestination.test%252Ffacebook",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.destination).toBe(
        "https://destination.test/facebook",
      );
      expect(firstResolveHop(payload)?.request?.url).toBe(
        "https://destination.test/facebook",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      [
        "google /url with q",
        "https://www.google.com/url?q=https%3A%2F%2Fdestination.test%2Fgoogle-q",
        "https://destination.test/google-q",
      ],
      [
        "google /url with sa and q",
        "https://www.google.com/url?sa=D&q=https%3A%2F%2Fdestination.test%2Fgoogle-sa-q",
        "https://destination.test/google-sa-q",
      ],
      [
        "t.me iv redirect",
        "https://t.me/iv?url=https%3A%2F%2Fdestination.test%2Ftelegram",
        "https://destination.test/telegram",
      ],
      [
        "twitter unsafe link warning",
        "https://twitter.com/safety/unsafe_link_warning?unsafe_link=https%3A%2F%2Fdestination.test%2Ftwitter-warning",
        "https://destination.test/twitter-warning",
      ],
      [
        "facebook l.php",
        "https://l.facebook.com/l.php?u=https%3A%2F%2Fdestination.test%2Ffacebook-l",
        "https://destination.test/facebook-l",
      ],
      [
        "facebook mobile flx warn",
        "https://m.facebook.com/flx/warn/?u=https%3A%2F%2Fdestination.test%2Ffacebook-m",
        "https://destination.test/facebook-m",
      ],
      [
        "facebook web flx warn",
        "https://www.facebook.com/flx/warn/?u=https%3A%2F%2Fdestination.test%2Ffacebook-www",
        "https://destination.test/facebook-www",
      ],
      [
        "youtube redirect q",
        "https://www.youtube.com/redirect?q=https%3A%2F%2Fdestination.test%2Fyoutube-q",
        "https://destination.test/youtube-q",
      ],
      [
        "apis.google.com additnow __lu",
        "https://apis.google.com/additnow/l?applicationId=1&__ls=ogb&__lu=https%3A%2F%2Fdestination.test%2Fgoogle-additnow",
        "https://destination.test/google-additnow",
      ],
      [
        "instagram accounts login next",
        "https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fwww.instagram.com%2Finsta%2F%3Fhl%3Den&is_from_rle",
        "https://www.instagram.com/insta/?hl=en",
      ],
    ])(
      "extracts %s destination before resolving",
      async (_label, wrappedUrl, expectedDestination) => {
        const fetchMock = installUpstreamMock({
          [expectedDestination]: () => new Response("ok", { status: 200 }),
        });

        const response = await SELF.fetch(
          `https://resolver.test/?url=${encodeURIComponent(wrappedUrl)}`,
        );
        const payload = await response.json<ResolvePayload>();

        expect(response.status).toBe(200);
        expect(payload.urls.destination).toBe(expectedDestination);
        expect(firstResolveHop(payload)?.request?.url).toBe(
          expectedDestination,
        );
        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
    );

    it("recursively unwraps nested redirect wrappers", async () => {
      const fetchMock = installUpstreamMock({
        "https://destination.test/nested": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=https%3A%2F%2Fwww.google.com%2Furl%3Fq%3Dhttps%253A%252F%252Fl.facebook.com%252Fl.php%253Fu%253Dhttps%25253A%25252F%25252Fdestination.test%25252Fnested",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.destination).toBe("https://destination.test/nested");
      expect(payload.embedded_url_rule).toBe("facebook-lphp");
      expect(firstResolveHop(payload)?.request?.url).toBe(
        "https://destination.test/nested",
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("unwraps google amp path URLs", async () => {
      const wrappedUrl =
        "https://www.google.com/amp/s/destination.test/google-amp";
      const expectedDestination = "https://destination.test/google-amp";
      const fetchMock = installUpstreamMock({
        [expectedDestination]: () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent(wrappedUrl)}`,
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.raw_destination).toBe(expectedDestination);
      expect(payload.urls.destination).toBe(expectedDestination);
      expect(payload.embedded_url_rule).toBe("google-amp-path");
      expect(firstResolveHop(payload)?.request?.url).toBe(expectedDestination);
      expect(payload.hops.some((hop) => hop.type === "extraction")).toBe(true);
      expect(payload.hops).toContainEqual({
        type: "extraction",
        next_url: expectedDestination,
        rule_id: "google-amp-path",
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("unwraps google amp path URLs without /s/", async () => {
      const wrappedUrl =
        "https://www.google.com/amp/destination.test/google-amp-no-s";
      const expectedDestination = "https://destination.test/google-amp-no-s";
      const fetchMock = installUpstreamMock({
        [expectedDestination]: () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent(wrappedUrl)}`,
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.raw_destination).toBe(expectedDestination);
      expect(payload.urls.destination).toBe(expectedDestination);
      expect(payload.embedded_url_rule).toBe("google-amp-path-no-s");
      expect(firstResolveHop(payload)?.request?.url).toBe(expectedDestination);
      expect(payload.hops.some((hop) => hop.type === "extraction")).toBe(true);
      expect(payload.hops).toContainEqual({
        type: "extraction",
        next_url: expectedDestination,
        rule_id: "google-amp-path-no-s",
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("extracts viglink redirect destination before resolving", async () => {
      const expectedDestination = "https://destination.test/viglink";
      const wrappedUrl = `https://redirect.viglink.com/?u=${encodeURIComponent(expectedDestination)}`;
      const fetchMock = installUpstreamMock({
        [expectedDestination]: () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        `https://resolver.test/?url=${encodeURIComponent(wrappedUrl)}`,
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.urls.raw_destination).toBe(expectedDestination);
      expect(payload.urls.destination).toBe(expectedDestination);
      expect(payload.embedded_url_rule).toBe("viglink-redirect");
      expect(firstResolveHop(payload)?.request?.url).toBe(expectedDestination);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("HEAD to GET fallback", () => {
    it("uses HEAD when redirect Location is present", async () => {
      const fetchMock = installUpstreamMock({
        "https://head-redirect.test/start": (request) => {
          expect(request.method).toBe("HEAD");
          return new Response(null, {
            status: 301,
            headers: { location: "https://example.com/final" },
          });
        },
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=head-redirect.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(firstResolveHop(payload)?.request.method).toBe("HEAD");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("falls back to GET when HEAD has no Location header", async () => {
      const methods: string[] = [];
      const fetchMock = installUpstreamMock({
        "https://head-fallback.test/start": (request) => {
          methods.push(request.method);
          if (request.method === "HEAD") {
            return new Response(null, { status: 200 });
          }
          return new Response(null, {
            status: 302,
            headers: { location: "https://example.com/final" },
          });
        },
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=head-fallback.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(methods).toEqual(["HEAD", "GET"]);
      expect(firstResolveHop(payload)?.request.method).toBe("GET");
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("stop_reason coverage", () => {
    it("stops with non_redirect_status", async () => {
      installUpstreamMock({
        "https://ok.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch("https://resolver.test/?url=ok.test");
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.redirects_followed).toBe(0);
      expect(payload.status).toBe(200);
      expect(payload.hops).toHaveLength(1);
    });

    it("stops with missing_location_header", async () => {
      installUpstreamMock({
        "https://missing-location.test/": () =>
          new Response(null, { status: 302 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=missing-location.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("missing_location_header");
      expect(payload.redirects_followed).toBe(0);
      expect(payload.status).toBe(302);
      expect(payload.hops[0]?.next_url).toBeNull();
    });

    it("stops with invalid_location_header", async () => {
      installUpstreamMock({
        "https://invalid-location.test/": () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://[::1" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=invalid-location.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("invalid_location_header");
      expect(payload.redirects_followed).toBe(0);
      expect(payload.status).toBe(302);
      expect(payload.hops[0]?.next_url).toBeNull();
    });

    it("stops with same_url_redirect", async () => {
      installUpstreamMock({
        "https://same.test/start": () =>
          new Response(null, {
            status: 301,
            headers: { location: "https://same.test/start" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=same.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("same_url_redirect");
      expect(payload.redirects_followed).toBe(0);
      expect(payload.status).toBe(301);
      expect(payload.urls.destination).toBe("https://same.test/start");
    });

    it("stops with cross_domain_redirect", async () => {
      installUpstreamMock({
        "https://short.ly/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://example.com/final" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=short.ly/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.redirects_followed).toBe(1);
      expect(payload.status).toBe(302);
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops).toHaveLength(1);
    });

    it("follows cross-domain redirects when stop-on-cross-domain=false", async () => {
      installUpstreamMock({
        "https://short.ly/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://example.com/hop" },
          }),
        "https://example.com/hop": () => new Response("done", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=short.ly/start&stop-on-cross-domain=false",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.redirects_followed).toBe(1);
      expect(payload.status).toBe(200);
      expect(payload.urls.destination).toBe("https://example.com/hop");
      expect(payload.hops).toHaveLength(2);
    });

    it("follows multi-hop cross-domain chain when stop-on-cross-domain=false", async () => {
      installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://other.test/hop" },
          }),
        "https://other.test/hop": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://destination.test/final" },
          }),
        "https://destination.test/final": () =>
          new Response("done", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start&stop-on-cross-domain=%20FaLsE%20",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.redirects_followed).toBe(2);
      expect(payload.status).toBe(200);
      expect(payload.urls.destination).toBe("https://destination.test/final");
      expect(payload.hops).toHaveLength(3);
    });

    it("continues through built-in URL shortener domains", async () => {
      const shortenerDomain = builtInContinueDomains[0];
      if (!shortenerDomain) {
        throw new Error("Expected at least one built-in continue domain");
      }

      installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://${shortenerDomain}/hop` },
          }),
        [`https://${shortenerDomain}/hop`]: () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://destination.test/final" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.redirects_followed).toBe(2);
      expect(payload.status).toBe(302);
      expect(payload.urls.destination).toBe("https://destination.test/final");
      expect(payload.hops).toHaveLength(2);
    });

    it("continues through subdomains and hand-maintained shortener domains", async () => {
      installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://vm.tiktok.com/abc" },
          }),
        "https://vm.tiktok.com/abc": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://eu.go.youtu.be/def" },
          }),
        "https://eu.go.youtu.be/def": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://destination.test/final" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.redirects_followed).toBe(3);
      expect(payload.urls.destination).toBe("https://destination.test/final");
    });

    it("includes custom comma-separated domains from env var in continue domains", () => {
      const result = createContinueDomains("custom1.test,custom2.test");
      expect(result.has("custom1.test")).toBe(true);
      expect(result.has("custom2.test")).toBe(true);
    });

    it("returns only built-in domains when env var is null or undefined", () => {
      const withNull = createContinueDomains(null);
      const withUndefined = createContinueDomains(undefined);
      expect(withNull).toEqual(withUndefined);
      expect(withNull.size).toBeGreaterThan(0);
    });

    it("follows non-www to www redirect on the same domain", async () => {
      installUpstreamMock({
        "https://example.com/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://www.example.com/final" },
          }),
        "https://www.example.com/final": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=example.com/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.redirects_followed).toBe(1);
      expect(payload.status).toBe(200);
      expect(payload.urls.destination).toBe("https://www.example.com/final");
      expect(payload.hops).toHaveLength(2);
    });

    it("unwraps embedded destination after cross_domain_redirect", async () => {
      installUpstreamMock({
        "https://short.ly/start": () =>
          new Response(null, {
            status: 302,
            headers: {
              location:
                "https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fexample.com%2Ffinal&is_from_rle",
            },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=short.ly/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.redirects_followed).toBe(1);
      expect(payload.status).toBe(302);
      expect(payload.hops).toHaveLength(2);
      expect(payload.hops[0]?.next_url).toBe(
        "https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fexample.com%2Ffinal&is_from_rle",
      );
      expect(payload.hops[0]?.type).toBe("resolve");
      expect(payload.hops[1]).toEqual({
        type: "extraction",
        next_url: "https://example.com/final",
        rule_id: "instagram-accounts-login",
      });
      expect(payload.urls.raw_destination).toBe(
        "https://www.instagram.com/accounts/login/?next=https%3A%2F%2Fexample.com%2Ffinal&is_from_rle",
      );
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.embedded_url_rule).toBe("instagram-accounts-login");
    });

    it("bounds traversal by the wrapped site, not the wrapper host", async () => {
      installUpstreamMock({
        "https://site.test/a": () =>
          new Response(null, {
            status: 301,
            headers: { location: "https://www.site.test/b" },
          }),
        "https://www.site.test/b": () => new Response("ok", { status: 200 }),
      });

      const wrapped = encodeURIComponent(
        `https://l.facebook.com/l.php?u=${encodeURIComponent("https://site.test/a")}`,
      );
      const response = await SELF.fetch(`https://resolver.test/?url=${wrapped}`);
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.redirects_followed).toBe(1);
      expect(payload.urls.destination).toBe("https://www.site.test/b");
    });

    it("skips a link wrapper mid-chain when the wrapped URL is followable", async () => {
      const fetchMock = installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: {
              location: `https://l.facebook.com/l.php?u=${encodeURIComponent("https://origin.test/landing")}`,
            },
          }),
        "https://origin.test/landing": () =>
          new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.urls.destination).toBe("https://origin.test/landing");
      expect(payload.embedded_url_rule).toBe("facebook-lphp");
      expect(payload.hops.map((hop) => hop.type)).toEqual([
        "resolve",
        "extraction",
        "resolve",
      ]);
      const fetched = fetchMock.mock.calls.map(([input]) => String(input));
      expect(fetched.some((url) => url.includes("l.facebook.com"))).toBe(
        false,
      );
    });

    it("stops at a wrapper without fetching it when the wrapped URL is cross-domain", async () => {
      const fetchMock = installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: {
              location: `https://l.facebook.com/l.php?u=${encodeURIComponent("https://elsewhere.test/page")}`,
            },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://elsewhere.test/page");
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("l.facebook.com"),
        ),
      ).toBe(false);
    });

    it("stops at a same-domain wrapper without fetching it when the wrapped URL is cross-domain", async () => {
      const fetchMock = installUpstreamMock({
        "https://www.google.com/search": () =>
          new Response(null, {
            status: 302,
            headers: {
              location: `https://www.google.com/url?q=${encodeURIComponent("https://elsewhere.test/page")}`,
            },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=https://www.google.com/search",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://elsewhere.test/page");
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/url?q="),
        ),
      ).toBe(false);
    });

    it("does not count a post-unwrap same-URL redirect in redirects_followed", async () => {
      installUpstreamMock({
        "https://origin.test/start": () =>
          new Response(null, {
            status: 302,
            headers: {
              location: `https://l.facebook.com/l.php?u=${encodeURIComponent("https://origin.test/start")}`,
            },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=origin.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("same_url_redirect");
      expect(payload.redirects_followed).toBe(0);
    });

    describe("follow-meta-refresh", () => {
      const htmlPage = (target: string) =>
        new Response(
          `<html><head><meta http-equiv="refresh" content="0; url=${target}"></head></html>`,
          { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
        );

      it("ignores meta refresh by default", async () => {
        const fetchMock = installUpstreamMock({
          "https://meta.test/start": () => htmlPage("https://meta.test/next"),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.stop_reason).toBe("non_redirect_status");
        expect(payload.redirects_followed).toBe(0);
        expect(payload.urls.destination).toBe("https://meta.test/start");
        expect(
          fetchMock.mock.calls.some(([input]) =>
            String(input).endsWith("/next"),
          ),
        ).toBe(false);
      });

      it("follows a meta refresh when follow-meta-refresh=true", async () => {
        installUpstreamMock({
          "https://meta.test/start": () => htmlPage("/next"),
          "https://meta.test/next": () => new Response("done", { status: 200 }),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true",
        );
        const payload = await response.json<ResolvePayload>();
        const [first, second] = payload.hops as Array<
          ResolveHopPayload & { redirect_type?: string }
        >;

        expect(payload.stop_reason).toBe("non_redirect_status");
        expect(payload.redirects_followed).toBe(1);
        expect(payload.urls.destination).toBe("https://meta.test/next");
        expect(first.status).toBe(200);
        expect(first.next_url).toBe("https://meta.test/next");
        expect(first.redirect_type).toBe("meta_refresh");
        expect(second.redirect_type).toBeUndefined();
      });

      it("chains meta refresh into normal redirects and still returns the body", async () => {
        installUpstreamMock({
          "https://meta.test/start": () => htmlPage("https://meta.test/hop"),
          "https://meta.test/hop": () =>
            new Response(null, {
              status: 302,
              headers: { location: "https://meta.test/final" },
            }),
          "https://meta.test/final": () => new Response("ok", { status: 200 }),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true&extract-response-body=true",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.redirects_followed).toBe(2);
        expect(payload.urls.destination).toBe("https://meta.test/final");
        expect(payload.hops[0]?.response?.body).toContain("http-equiv");
      });

      it("respects cross-domain stopping for meta refresh targets", async () => {
        installUpstreamMock({
          "https://meta.test/start": () => htmlPage("https://elsewhere.test/x"),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.stop_reason).toBe("cross_domain_redirect");
        expect(payload.urls.destination).toBe("https://elsewhere.test/x");
      });

      it("only scans HTML responses", async () => {
        installUpstreamMock({
          "https://meta.test/start": () =>
            new Response(
              '<meta http-equiv="refresh" content="0; url=https://meta.test/next">',
              { status: 200, headers: { "content-type": "text/plain" } },
            ),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.stop_reason).toBe("non_redirect_status");
        expect(payload.redirects_followed).toBe(0);
      });

      it("stops on a meta refresh loop", async () => {
        installUpstreamMock({
          "https://meta.test/start": () => htmlPage("https://meta.test/start"),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.stop_reason).toBe("same_url_redirect");
      });

      it("follows a meta refresh from an earlier user-agent in the chain", async () => {
        const iosUserAgents = new Set(userAgentPoolsFile.pools.ios);
        installUpstreamMock({
          "https://meta.test/start": (request) => {
            const requestUserAgent = request.headers.get("user-agent") ?? "";
            if (iosUserAgents.has(requestUserAgent)) {
              return htmlPage("https://meta.test/next");
            }
            return new Response("blocked", { status: 403 });
          },
          "https://meta.test/next": () => new Response("done", { status: 200 }),
        });

        const response = await SELF.fetch(
          "https://resolver.test/?url=meta.test/start&follow-meta-refresh=true&user-agent=ios,windows",
        );
        const payload = await response.json<ResolvePayload>();

        expect(payload.stop_reason).toBe("non_redirect_status");
        expect(payload.redirects_followed).toBe(1);
        expect(payload.urls.destination).toBe("https://meta.test/next");
        expect(payload.hops[0]?.request.user_agents?.[0]?.type).toBe("ios");
        expect(payload.hops[0]?.redirect_type).toBe("meta_refresh");
      });
    });

    it("stops with max_hops_reached", async () => {
      const routes: Record<string, UpstreamHandler> = {};
      let current = "https://loop.test/start";
      for (let i = 0; i < 10; i += 1) {
        const next = `https://loop.test/hop-${i + 1}`;
        routes[current] = () =>
          new Response(null, { status: 302, headers: { location: next } });
        current = next;
      }

      installUpstreamMock(routes);

      const response = await SELF.fetch(
        "https://resolver.test/?url=loop.test/start",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("max_hops_reached");
      expect(payload.redirects_followed).toBe(10);
      expect(payload.status).toBe(302);
      expect(payload.hops).toHaveLength(10);
      expect(payload.urls.destination).toBe("https://loop.test/hop-10");
    });

    it("stops with upstream_timeout when fetch aborts", async () => {
      installUpstreamMock({
        "https://timeout.test/": () => {
          const abortError = new Error("timed out");
          abortError.name = "AbortError";
          throw abortError;
        },
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=timeout.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("upstream_timeout");
      expect(payload.redirects_followed).toBe(0);
      expect(payload.status).toBe(504);
      expect(payload.hops).toHaveLength(1);
      expect(payload.hops[0]?.status).toBe(504);
      expect(payload.hops[0]?.next_url).toBeNull();
    });
  });

  describe("debug flag", () => {
    it("resolves worker IP when debug=true (case/whitespace tolerant)", async () => {
      const fetchMock = installUpstreamMock({
        "https://debug.test/": () => new Response("ok", { status: 200 }),
        "https://checkip.amazonaws.com/": () =>
          new Response("203.0.113.10\n", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=debug.test&debug=%20TrUe%20",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.worker.ip).toBe("203.0.113.10");
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("does not resolve worker IP when debug is false", async () => {
      const fetchMock = installUpstreamMock({
        "https://debug-off.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=debug-off.test&debug=false",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.worker.ip).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("extract-response-body flag", () => {
    it("includes response.body on each resolve hop when extract-response-body=true", async () => {
      installUpstreamMock({
        "https://hop-bodies.test/start": () =>
          new Response(null, {
            status: 302,
            headers: { location: "/done" },
          }),
        "https://hop-bodies.test/done": () =>
          new Response("<html>final</html>", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=hop-bodies.test/start&extract-response-body=true",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.stop_reason).toBe("non_redirect_status");
      expect(payload.hops).toHaveLength(2);
      expect(payload.hops[0]?.response?.body).toBe("");
      expect(payload.hops[1]?.response?.body).toBe("<html>final</html>");
    });

    it("omits response.body from resolve hops when extract-response-body is not set", async () => {
      installUpstreamMock({
        "https://no-bodies.test/": () =>
          new Response("<html>page</html>", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=no-bodies.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.hops).toHaveLength(1);
      expect(payload.hops[0]?.response?.body).toBeUndefined();
    });

    it("omits response.body when extract-response-body=false", async () => {
      installUpstreamMock({
        "https://bodies-off.test/": () =>
          new Response("<html>page</html>", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=bodies-off.test&extract-response-body=false",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.hops[0]?.response?.body).toBeUndefined();
    });

    it("truncates oversized response bodies and flags it", async () => {
      installUpstreamMock({
        "https://big-body.test/": () =>
          new Response("x".repeat(1024 * 1024 + 500), { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=big-body.test&extract-response-body=true",
      );
      const payload = await response.json<ResolvePayload>();
      const hopResponse = payload.hops[0]?.response as {
        body?: string;
        body_truncated?: boolean;
      };

      expect(response.status).toBe(200);
      expect(hopResponse.body).toHaveLength(1024 * 1024);
      expect(hopResponse.body_truncated).toBe(true);
    });

    it("does not flag bodies that fit", async () => {
      installUpstreamMock({
        "https://small-body.test/": () => new Response("hi", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=small-body.test&extract-response-body=true",
      );
      const payload = await response.json<ResolvePayload>();
      const hopResponse = payload.hops[0]?.response as {
        body?: string;
        body_truncated?: boolean;
      };

      expect(hopResponse.body).toBe("hi");
      expect(hopResponse.body_truncated).toBeUndefined();
    });

    it("always includes response.headers on resolve hops", async () => {
      installUpstreamMock({
        "https://hop-headers.test/": () =>
          new Response("ok", {
            status: 200,
            headers: { "x-test": "value" },
          }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=hop-headers.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.hops[0]?.response?.headers?.["x-test"]).toBe("value");
    });
  });

  describe("user-agent", () => {
    it.each(USER_AGENT_HEADER_TYPES)(
      "selects and reuses a %s user agent across hops",
      async (userAgentType) => {
        const requestUserAgents: Array<string | null> = [];
        installUpstreamMock({
          "https://ua.test/start": (request) => {
            requestUserAgents.push(request.headers.get("user-agent"));
            return new Response(null, {
              status: 302,
              headers: { location: "/done" },
            });
          },
          "https://ua.test/done": (request) => {
            requestUserAgents.push(request.headers.get("user-agent"));
            return new Response("ok", { status: 200 });
          },
        });

        vi.spyOn(Math, "random").mockReturnValue(0);

        const response = await SELF.fetch(
          `https://resolver.test/?url=ua.test/start&user-agent=${userAgentType.toUpperCase()}`,
        );
        const payload = await response.json<ResolvePayload>();
        const expected = userAgentPools[userAgentType][0];

        expect(response.status).toBe(200);
        expect(payload.user_agent).toEqual({
          type: userAgentType,
          value: expected,
        });
        expect(payload.hops[0]?.request.user_agents).toEqual([
          { type: userAgentType, value: expected },
        ]);
        expect(payload.hops[1]?.request.user_agents).toEqual([
          { type: userAgentType, value: expected },
        ]);
        expect(requestUserAgents).toEqual([expected, expected, expected]);
      },
    );

    it("uses the explicit none user-agent type with no header", async () => {
      const requestUserAgents: Array<string | null> = [];
      installUpstreamMock({
        "https://ua-none.test/start": (request) => {
          requestUserAgents.push(request.headers.get("user-agent"));
          return new Response(null, {
            status: 302,
            headers: { location: "/done" },
          });
        },
        "https://ua-none.test/done": (request) => {
          requestUserAgents.push(request.headers.get("user-agent"));
          return new Response("ok", { status: 200 });
        },
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-none.test/start&user-agent=none",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "none", value: null });
      expect(payload.hops[0]?.request.user_agents).toEqual([
        { type: "none", value: null },
      ]);
      expect(payload.hops[1]?.request.user_agents).toEqual([
        { type: "none", value: null },
      ]);
      expect(requestUserAgents).toEqual([null, null, null]);
    });

    it("tries ordered user-agent values when 200 has no location", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://ua-chain.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response("landing page", { status: 200 });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-chain.test/start&user-agent=ios,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "android", value: android });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "non_redirect_status",
          resolved_url: null,
        },
        { type: "android", value: android },
      ]);
      expect(seenUserAgents).toEqual([ios, ios, android]);
    });

    it("tries next user-agent when redirect has no location header", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://ua-missing-location.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response(null, { status: 302 });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-missing-location.test/start&user-agent=ios,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "android", value: android });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "missing_location_header",
          resolved_url: null,
        },
        { type: "android", value: android },
      ]);
      expect(seenUserAgents).toEqual([ios, ios, android]);
    });

    it("tries next user-agent when earlier attempt times out", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://ua-timeout-chain.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            const abortError = new Error("timed out");
            abortError.name = "AbortError";
            throw abortError;
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-timeout-chain.test/start&user-agent=ios,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "android", value: android });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "upstream_timeout",
          resolved_url: null,
        },
        { type: "android", value: android },
      ]);
      expect(seenUserAgents).toEqual([ios, ios, android]);
    });

    it("can retry with no header as part of an ordered user-agent chain", async () => {
      const ios = userAgentPools.ios[0];
      const requestUserAgents: Array<string | null> = [];

      installUpstreamMock({
        "https://ua-chain-none.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          requestUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response("landing page", { status: 200 });
          }

          if (requestUserAgent === null) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-chain-none.test/start&user-agent=ios,none,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "none", value: null });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "non_redirect_status",
          resolved_url: null,
        },
        { type: "none", value: null },
      ]);
      expect(requestUserAgents).toEqual([ios, ios, null]);
    });

    it("tries next user-agent when location scheme is not http/https", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://scheme-chain.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response(null, {
              status: 302,
              headers: { location: "myapp://open" },
            });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=scheme-chain.test/start&user-agent=ios,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "android", value: android });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "non_http_https_scheme",
          resolved_url: "myapp://open",
        },
        { type: "android", value: android },
      ]);
      expect(seenUserAgents).toEqual([ios, android]);
    });

    it("tries next user-agent when android gets redirected to Google Play", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://store-chain-play.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: {
                location:
                  "https://play.google.com/store/apps/details?id=com.example.app",
              },
            });
          }

          if (requestUserAgent === ios) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=store-chain-play.test/start&user-agent=android,ios",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "ios", value: ios });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        {
          type: "android",
          value: android,
          retry_reason: "app_store_redirect",
          resolved_url:
            "https://play.google.com/store/apps/details?id=com.example.app",
        },
        { type: "ios", value: ios },
      ]);
      expect(seenUserAgents).toEqual([android, ios]);
    });

    it("tries next user-agent when ios gets redirected to Apple App Store", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://store-chain-ios.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response(null, {
              status: 302,
              headers: {
                location: "https://apps.apple.com/us/app/example/id123456789",
              },
            });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=store-chain-ios.test/start&user-agent=ios,android",
      );
      const payload: ResolvePayload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "android", value: android });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request?.user_agents).toEqual([
        {
          type: "ios",
          value: ios,
          retry_reason: "app_store_redirect",
          resolved_url: "https://apps.apple.com/us/app/example/id123456789",
        },
        { type: "android", value: android },
      ]);
      expect(seenUserAgents).toEqual([ios, android]);
    });

    it("allows non-http location schemes when enforcement is disabled", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://scheme-optional.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response(null, {
              status: 302,
              headers: { location: "myapp://open" },
            });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=scheme-optional.test/start&user-agent=ios,android&enforce-http-scheme=false",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "ios", value: ios });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("myapp://open");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        { type: "ios", value: ios },
      ]);
      expect(seenUserAgents).toEqual([ios]);
    });

    it("follows location even when status is non-3xx", async () => {
      const ios = userAgentPools.ios[0];
      const android = userAgentPools.android[0];
      const seenUserAgents: string[] = [];

      installUpstreamMock({
        "https://status-chain.test/start": (request) => {
          const requestUserAgent = request.headers.get("user-agent");
          if (requestUserAgent) seenUserAgents.push(requestUserAgent);

          if (requestUserAgent === ios) {
            return new Response("not found", {
              status: 404,
              headers: { location: "https://example.com/final" },
            });
          }

          if (requestUserAgent === android) {
            return new Response(null, {
              status: 302,
              headers: { location: "https://example.com/final" },
            });
          }

          throw new Error(`Unexpected user-agent: ${requestUserAgent}`);
        },
      });

      vi.spyOn(Math, "random").mockReturnValue(0);

      const response = await SELF.fetch(
        "https://resolver.test/?url=status-chain.test/start&user-agent=ios,android",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toEqual({ type: "ios", value: ios });
      expect(payload.stop_reason).toBe("cross_domain_redirect");
      expect(payload.urls.destination).toBe("https://example.com/final");
      expect(payload.hops[0]?.request.user_agents).toEqual([
        { type: "ios", value: ios },
      ]);
      expect(seenUserAgents).toEqual([ios]);
    });

    it("returns null user_agent when user-agent param is invalid", async () => {
      installUpstreamMock({
        "https://ua-invalid.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-invalid.test&user-agent=nintendo",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toBeNull();
    });

    it("returns null user_agent when user-agent param is missing", async () => {
      installUpstreamMock({
        "https://ua-missing.test/": () => new Response("ok", { status: 200 }),
      });

      const response = await SELF.fetch(
        "https://resolver.test/?url=ua-missing.test",
      );
      const payload = await response.json<ResolvePayload>();

      expect(response.status).toBe(200);
      expect(payload.user_agent).toBeNull();
    });
  });

  it("returns 502 when upstream fetch throws non-abort errors", async () => {
    installUpstreamMock({
      "https://broken.example/": () => {
        throw new Error("upstream down");
      },
    });

    const response = await SELF.fetch(
      "https://resolver.test/?url=broken.example",
    );
    const payload = await response.json<{ error: string; details: string }>();

    expect(response.status).toBe(502);
    expect(payload.error).toBe("Failed to resolve URL");
    expect(payload.details).toContain("upstream down");
  });
});
