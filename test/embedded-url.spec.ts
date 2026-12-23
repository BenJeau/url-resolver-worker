import { describe, expect, it } from "vitest";
import { extractEmbeddedDestination } from "../src/embedded-url";

function extract(input: string) {
  return extractEmbeddedDestination(new URL(input));
}

describe("extractEmbeddedDestination rules", () => {
  it.each([
    [
      "google-url (country TLD)",
      "https://www.google.co.uk/url?q=https%3A%2F%2Fexample.com%2Fa",
      "google-url",
      "https://example.com/a",
    ],
    [
      "google-url (com.au)",
      "https://www.google.com.au/url?q=https%3A%2F%2Fexample.com%2Fa",
      "google-url",
      "https://example.com/a",
    ],
    [
      "google ads via googleadservices",
      "https://www.googleadservices.com/pagead/aclk?sa=L&ai=abc&adurl=https%3A%2F%2Fexample.com%2Foffer",
      "google-ads-click",
      "https://example.com/offer",
    ],
    [
      "AMP cache with /c/s/",
      "https://example-com.cdn.ampproject.org/c/s/example.com/article",
      "amp-cache",
      "https://example.com/article",
    ],
    [
      "facebook l.php on www",
      "https://www.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Ffb",
      "facebook-lphp-www",
      "https://example.com/fb",
    ],
    [
      "messenger linkshim",
      "https://l.messenger.com/l.php?u=https%3A%2F%2Fexample.com%2Fm",
      "meta-linkshim",
      "https://example.com/m",
    ],
    [
      "threads linkshim",
      "https://l.threads.net/?u=https%3A%2F%2Fexample.com%2Ft",
      "meta-linkshim",
      "https://example.com/t",
    ],
    [
      "linkedin safety/go",
      "https://www.linkedin.com/safety/go?url=https%3A%2F%2Fexample.com%2Fli",
      "linkedin-safety-go",
      "https://example.com/li",
    ],
    [
      "Microsoft Safe Links",
      "https://nam02.safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com%2Fpage%3Fa%3D1&data=05%7C01%7Cx&sdata=abc&reserved=0",
      "microsoft-safelinks",
      "https://example.com/page?a=1",
    ],
    [
      "Proofpoint v2",
      "https://urldefense.proofpoint.com/v2/url?u=https-3A__example.com_path-3Fa-3D1-26b-3D2&d=DwMF&c=abc",
      "proofpoint-v2",
      "https://example.com/path?a=1&b=2",
    ],
    [
      "Proofpoint v1",
      "https://urldefense.proofpoint.com/v1/url?u=http://example.com/x&k=abc",
      "proofpoint-v1",
      "http://example.com/x",
    ],
    [
      "Proofpoint v3 without placeholders",
      "https://urldefense.com/v3/__https://example.com/a/b__;!!AbC123$",
      "proofpoint-v3",
      "https://example.com/a/b",
    ],
    [
      "Proofpoint v3 with a query string in the wrapped URL",
      "https://urldefense.com/v3/__https://example.com/a?x=1__;!!AbC123$",
      "proofpoint-v3",
      "https://example.com/a?x=1",
    ],
    [
      "Proofpoint v3 restoring a single * placeholder",
      "https://urldefense.com/v3/__https://example.com/search*q=a__;Pw!!AbC123$",
      "proofpoint-v3",
      "https://example.com/search?q=a",
    ],
    [
      "Proofpoint v3 restoring * to a literal asterisk",
      "https://urldefense.com/v3/__https://example.com/a*b__;Kg!!AbC$",
      "proofpoint-v3",
      "https://example.com/a*b",
    ],
    [
      "Proofpoint v3 on urldefense.us",
      "https://urldefense.us/v3/__https://example.com/us__;!!AbC123$",
      "proofpoint-v3",
      "https://example.com/us",
    ],
    [
      "Proofpoint v2 on urldefense.com",
      "https://urldefense.com/v2/url?u=https-3A__example.com_v2&d=DwMF&c=abc",
      "proofpoint-v2",
      "https://example.com/v2",
    ],
    [
      "Teams Safe Links",
      "https://statics.teams.cdn.office.net/evergreen-assets/safelinks/2/atp-safelinks.html?url=https%3A%2F%2Fexample.com%2Fteams&dest=https%3A%2F%2Fteams.microsoft.com%2Fapi",
      "teams-safelinks",
      "https://example.com/teams",
    ],
    [
      "Teams Safe Links on the onecdn host",
      "https://teams.public.onecdn.static.microsoft/evergreen-assets/safelinks/2/atp-safelinks.html?url=https%3A%2F%2Fexample.com%2Fonecdn",
      "teams-safelinks",
      "https://example.com/onecdn",
    ],
    [
      "Outlook on the web safelink",
      "https://outlook.office.com/mail/safelink.html?url=https%3A%2F%2Fexample.com%2Fowa",
      "outlook-owa-safelink",
      "https://example.com/owa",
    ],
    [
      "Microsoft Safe Links US Gov cloud",
      "https://nam.safelinks.protection.office365.us/?url=https%3A%2F%2Fexample.com%2Fgov&data=1",
      "microsoft-safelinks",
      "https://example.com/gov",
    ],
    [
      "Cisco secure-web",
      "https://secure-web.cisco.com/1abcToken/https%3A%2F%2Fexample.com%2Fcisco%3Fx%3D1",
      "cisco-secure-web",
      "https://example.com/cisco?x=1",
    ],
    [
      "Barracuda Link Protection",
      "https://linkprotect.cudasvc.com/url?a=https%3A%2F%2Fexample.com%2Fbarracuda&c=E,1,sig",
      "barracuda-linkprotect",
      "https://example.com/barracuda",
    ],
    [
      "Sophos protection",
      "https://eu-central-1.protection.sophos.com/?d=example.com&u=aHR0cHM6Ly9leGFtcGxlLmNvbS9zb3Bob3M=",
      "sophos-protection",
      "https://example.com/sophos",
    ],
    [
      "Trend Micro clicktime",
      "https://ems-urlprotect.trendmicro.com/wis/clicktime/v1/query?url=https%3A%2F%2Fexample.com%2Ftm&umid=1",
      "trendmicro-clicktime",
      "https://example.com/tm",
    ],
    [
      "FireEye protect",
      "https://protect2.fireeye.com/url?k=abc&u=https://example.com/fireeye",
      "fireeye-protect",
      "https://example.com/fireeye",
    ],
    [
      "Symantec clicktime",
      "https://clicktime.symantec.com/a/1/token=?d=abc&u=https%3A%2F%2Fexample.com%2Fsymantec",
      "symantec-clicktime",
      "https://example.com/symantec",
    ],
    [
      "Check Point v2",
      "https://protect.checkpoint.com/v2/___https://example.com/cp?x=1___.YXAz",
      "checkpoint-v2",
      "https://example.com/cp?x=1",
    ],
    [
      "Amazon SES awstrack",
      "https://abc.r.us-east-1.awstrack.me/L0/https:%2F%2Fexample.com%2Fses%3Fx%3D1/1/0100/sig",
      "amazon-ses-awstrack",
      "https://example.com/ses?x=1",
    ],
    [
      "Slack redirect",
      "https://slack-redir.net/link?url=https%3A%2F%2Fexample.com%2Fs&v=3",
      "slack-redir",
      "https://example.com/s",
    ],
    [
      "Steam link filter",
      "https://steamcommunity.com/linkfilter/?u=https%3A%2F%2Fexample.com%2Fsteam",
      "steam-linkfilter",
      "https://example.com/steam",
    ],
    [
      "VK away",
      "https://vk.com/away.php?utf=1&to=https%3A%2F%2Fexample.com%2Fvk",
      "vk-away",
      "https://example.com/vk",
    ],
    [
      "TikTok link",
      "https://www.tiktok.com/link/v2?aid=1988&lang=en&scene=bio_url&target=https%3A%2F%2Fexample.com%2Ftt",
      "tiktok-link",
      "https://example.com/tt",
    ],
    [
      "Bing click (base64 with a1 prefix)",
      "https://www.bing.com/ck/a?!&&p=abc&u=a1aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdlP2E9MQ&ntb=1",
      "bing-ck",
      "https://example.com/page?a=1",
    ],
    [
      "Yahoo search redirect",
      "https://r.search.yahoo.com/_ylt=Awr/RV=2/RE=1/RO=10/RU=https%3a%2f%2fexample.com%2fyahoo/RK=2/RS=abc-",
      "yahoo-search-redirect",
      "https://example.com/yahoo",
    ],
    [
      "Rakuten LinkSynergy",
      "https://click.linksynergy.com/deeplink?id=abc&mid=1&murl=https%3A%2F%2Fexample.com%2Frakuten",
      "rakuten-linksynergy",
      "https://example.com/rakuten",
    ],
    [
      "Awin",
      "https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued=https%3A%2F%2Fexample.com%2Fawin",
      "awin-cread",
      "https://example.com/awin",
    ],
    [
      "ShareASale (scheme-less target)",
      "https://www.shareasale.com/r.cfm?b=1&u=2&m=3&urllink=example.com%2Fshare",
      "shareasale-redirect",
      "https://example.com/share",
    ],
    [
      "Skimlinks",
      "https://go.skimresources.com/?id=1X2&url=https%3A%2F%2Fexample.com%2Fskim",
      "skimlinks-redirect",
      "https://example.com/skim",
    ],
    [
      "Commission Junction",
      "https://www.anrdoezrs.net/links/123/type/dlg/sid/x/https://example.com/cj?url=https%3A%2F%2Fexample.com%2Fcj",
      "cj-click",
      "https://example.com/cj",
    ],
  ])("%s", (_name, input, ruleId, destination) => {
    const result = extract(input);

    expect(result.ruleId).toBe(ruleId);
    expect(result.destination.toString()).toBe(destination);
    expect(result.hops.at(-1)).toEqual({
      next_url: destination,
      rule_id: ruleId,
    });
  });

  it.each([
    [
      "look-alike google host",
      "https://google.evil.example/url?q=https%3A%2F%2Fexample.com",
    ],
    [
      "host merely containing google.",
      "https://notgoogle.com/url?q=https%3A%2F%2Fexample.com",
    ],
    [
      "Bing click without the a1 marker",
      "https://www.bing.com/ck/a?u=aHR0cHM6Ly9leGFtcGxlLmNvbS9wYWdl",
    ],
    [
      "Proofpoint v3 with unrestorable * placeholders",
      "https://urldefense.com/v3/__https://example.com/a*b__;!!AbC$",
    ],
    ["safelinks host without url param", "https://x.safelinks.protection.outlook.com/?data=1"],
    [
      "Teams host without a safelinks path",
      "https://statics.teams.cdn.office.net/evergreen-assets/foo.html?url=https%3A%2F%2Fexample.com",
    ],
    ["plain page", "https://example.com/path?url=https%3A%2F%2Fother.test"],
  ])("does not extract: %s", (_name, input) => {
    const result = extract(input);

    expect(result.ruleId).toBeNull();
    expect(result.destination.toString()).toBe(new URL(input).toString());
    expect(result.hops).toEqual([]);
  });

  it("unwraps nested wrappers of different kinds", () => {
    const inner = "https://example.com/final";
    const slack = `https://slack-redir.net/link?url=${encodeURIComponent(inner)}`;
    const safelinks = `https://eur01.safelinks.protection.outlook.com/?url=${encodeURIComponent(slack)}&data=1`;

    const result = extract(safelinks);

    expect(result.destination.toString()).toBe(inner);
    expect(result.hops.map((hop) => hop.rule_id)).toEqual([
      "microsoft-safelinks",
      "slack-redir",
    ]);
  });
});
