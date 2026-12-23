import { describe, expect, it } from "vitest";
import { findMetaRefreshUrl } from "../src/meta-refresh";

const base = new URL("https://origin.test/dir/page");
const find = (html: string) => findMetaRefreshUrl(html, base)?.toString() ?? null;

describe("findMetaRefreshUrl", () => {
  it.each([
    ['<meta http-equiv="refresh" content="0; url=https://dest.test/a">', "https://dest.test/a"],
    ['<meta http-equiv="refresh" content="0;URL=\'https://dest.test/a\'">', "https://dest.test/a"],
    ["<meta http-equiv='Refresh' content='3;https://dest.test/a'>", "https://dest.test/a"],
    ['<META HTTP-EQUIV=refresh CONTENT="0; url=https://dest.test/a">', "https://dest.test/a"],
    ['<meta content="0; url=https://dest.test/a" http-equiv="refresh" />', "https://dest.test/a"],
    ['<meta http-equiv="refresh" content="0; url=/abs">', "https://origin.test/abs"],
    ['<meta http-equiv="refresh" content="0; url=rel">', "https://origin.test/dir/rel"],
    ['<meta http-equiv="refresh" content="0; url=https://dest.test/a?x=1&amp;y=2">', "https://dest.test/a?x=1&y=2"],
    ['<meta http-equiv="refresh" content="0, https://dest.test/a">', "https://dest.test/a"],
    ['<meta http-equiv="refresh" content="0.5; url=https://dest.test/a">', "https://dest.test/a"],
    ['<html><head><title>x</title><meta charset="utf-8"><meta http-equiv="refresh" content="1;url=https://dest.test/a"></head>', "https://dest.test/a"],
  ])("finds the target in %s", (html, expected) => {
    expect(find(html)).toBe(expected);
  });

  it.each([
    ["no meta tags", "<html><body>hi</body></html>"],
    ["other http-equiv", '<meta http-equiv="content-type" content="text/html">'],
    ["reload without url", '<meta http-equiv="refresh" content="30">'],
    ["long delay (page reload)", '<meta http-equiv="refresh" content="600; url=https://dest.test/a">'],
    ["javascript: scheme", '<meta http-equiv="refresh" content="0; url=javascript:alert(1)">'],
    ["data: scheme", '<meta http-equiv="refresh" content="0; url=data:text/html,hi">'],
    ["empty target", '<meta http-equiv="refresh" content="0; url=">'],
    [
      "commented-out tag",
      '<!-- <meta http-equiv="refresh" content="0; url=https://dest.test/a"> -->',
    ],
  ])("returns null for %s", (_name, html) => {
    expect(find(html)).toBeNull();
  });

  it("skips an invalid first tag and uses a later valid one", () => {
    expect(
      find(
        '<meta http-equiv="refresh" content="0; url=javascript:x"><meta http-equiv="refresh" content="0; url=https://dest.test/ok">',
      ),
    ).toBe("https://dest.test/ok");
  });
});
