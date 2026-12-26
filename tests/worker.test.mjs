import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { classifyAsset, isInstallableAsset, normalizeRelease, PLUGINS } from "../src/plugins.js";
import {
  handleReleasesApi,
  handleDownloadProxy,
  handleArtifactDownloadProxy
} from "../src/worker.js";

const sha = body => createHash("sha256").update(body).digest("hex");

test("isInstallableAsset filters checksum and metadata files", () => {
  assert.equal(isInstallableAsset("FanqieX-2.0.3.dylib"), true);
  assert.equal(isInstallableAsset("Dye_arm64e.dylib"), true);
  assert.equal(isInstallableAsset("Dye_2.0.3_arm64-rootless.deb"), true);
  assert.equal(isInstallableAsset("FanqieX-2.0.3.framework.zip"), true);
  assert.equal(isInstallableAsset("SHA256SUMS.txt"), false);
  assert.equal(isInstallableAsset("VERIFICATION.json"), false);
  assert.equal(isInstallableAsset("BUILD-ENVIRONMENT.json"), false);
  assert.equal(isInstallableAsset("VERSION"), false);
});

test("classifyAsset distinguishes arm64, arm64e, generic dylib, and deb variants", () => {
  assert.equal(classifyAsset("Dye_arm64.dylib").kind, "dylib-arm64");
  assert.equal(classifyAsset("Dye_arm64e.dylib").kind, "dylib-arm64e");
  assert.equal(classifyAsset("Honggo-1.7.1.dylib").kind, "dylib");
  assert.equal(classifyAsset("FanqieX-2.0.3-rootless.deb").kind, "rootless");
  assert.equal(classifyAsset("Dye_2.0.3_arm64e-roothide.deb").kind, "roothide");
  assert.equal(classifyAsset("Dye_2.0.3_arm-rootful.deb").kind, "rootful");
  assert.equal(classifyAsset("FanqieX-2.0.3.framework.zip").kind, "framework");
});

test("handleReleasesApi prioritizes test prereleases and exposes both latestTest and latestStable", async () => {
  const mockFetch = async (url) => {
    if (url.includes("SOLHK/Honggo/releases")) {
      return new Response(
        JSON.stringify([
          {
            tag_name: "v1.7.1-test",
            name: "Honggo 1.7.1 测试版",
            published_at: "2026-12-13T05:45:52Z",
            prerelease: true,
            html_url: "https://github.com/SOLHK/Honggo/releases/tag/v1.7.1-test",
            body: "Test channel build",
            assets: [
              { name: "SHA256SUMS.txt", size: 120 },
              { name: "Honggo-1.7.1.dylib", size: 2100000 }
            ]
          },
          {
            tag_name: "v1.6.2",
            name: "Honggo 1.6.2",
            published_at: "2026-12-07T17:28:07Z",
            prerelease: false,
            html_url: "https://github.com/SOLHK/Honggo/releases/tag/v1.6.2",
            body: "Stable build",
            assets: [{ name: "Honggo-1.6.2.dylib", size: 2095000 }]
          }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("SOLHK/WeChatStyle/releases")) {
      return new Response(
        JSON.stringify([
          {
            tag_name: "v1.7.8",
            name: "WeChatStyle 1.7.8",
            published_at: "2026-12-12T07:52:07Z",
            prerelease: false,
            html_url: "https://github.com/SOLHK/WeChatStyle/releases/tag/v1.7.8",
            body: "Stable build",
            assets: [{ name: "WeChatStyle-1.7.8.dylib", size: 961520 }]
          }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("SOLHK/WeChatStyle/actions/runs/49070390992/artifacts")) {
      return new Response(
        JSON.stringify({
          artifacts: [
            { id: 998877, name: "WeChatStyle-1.8.0-dylib", size_in_bytes: 505872, expired: false }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (url.includes("SOLHK/WeChatStyle/actions/runs")) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            {
              id: 49070390992,
              name: "Build WeChatStyle 1.8.0 dylib",
              head_sha: "13d26e3abcdef",
              updated_at: "2026-12-13T05:11:46Z",
              html_url: "https://github.com/SOLHK/WeChatStyle/actions/runs/49070390992",
              head_commit: { message: "feat: 1.8.0 liquid glass updates" }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("not mocked", { status: 403 });
  };

  const res = await handleReleasesApi(
    new Request("https://naloia.example/api/releases"),
    { GITHUB_TOKEN: "test-token" },
    null,
    mockFetch
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.plugins.length, PLUGINS.length);

  const hg = data.plugins.find((p) => p.id === "honggo");
  assert.equal(hg.source, "github");
  assert.equal(hg.latestTest.tag, "v1.7.1-test");
  assert.equal(hg.latestStable.tag, "v1.6.2");

  const wc = data.plugins.find((p) => p.id === "wechatstyle");
  assert.equal(wc.latestTest.tag, "1.8.0-test");
  assert.equal(wc.latestTest.sourceType, "actions");
  assert.equal(wc.latestTest.assets[0].proxyUrl, "/download-artifact/wechatstyle/998877/WeChatStyle-1.8.0-dylib.zip");
  assert.equal(wc.latestStable.tag, "v1.7.8");
});

test("handleDownloadProxy enforces plugin allowlist and safe filenames", async () => {
  const mockFetch = async url => url.includes("/releases/tags/")
    ? Response.json({ assets: [{ name: "Honggo-1.7.1.dylib", digest: "sha256:" + sha("binary-bytes") }] })
    : new Response("binary-bytes", {
    status: 200,
    headers: { "content-type": "application/octet-stream", "content-length": "12" }
  });

  const unknownPlugin = await handleDownloadProxy(
    new Request("https://naloia.example/download/evil/v1/a.dylib"),
    {},
    null,
    mockFetch
  );
  assert.equal(unknownPlugin.status, 404);

  const traversal = await handleDownloadProxy(
    new Request("https://naloia.example/download/fanqiex/v2.0.3/..%2Fsecret.dylib"),
    {},
    null,
    mockFetch
  );
  assert.equal(traversal.status, 400);

  const ok = await handleDownloadProxy(
    new Request("https://naloia.example/download/honggo/v1.7.1-test/Honggo-1.7.1.dylib"),
    {},
    null,
    mockFetch
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="Honggo-1.7.1.dylib"');
});

test("handleArtifactDownloadProxy validates allowlist and token", async () => {
  const mockFetch = async url => url.endsWith("/998877")
    ? Response.json({ digest: "sha256:" + sha("zip-bytes") })
    : new Response("zip-bytes", {
    status: 200,
    headers: { "content-type": "application/zip", "content-length": "9" }
  });

  const noToken = await handleArtifactDownloadProxy(
    new Request("https://naloia.example/download-artifact/wechatstyle/998877/WeChatStyle-1.8.0-dylib.zip"),
    {},
    null,
    mockFetch
  );
  assert.equal(noToken.status, 503);

  const badId = await handleArtifactDownloadProxy(
    new Request("https://naloia.example/download-artifact/wechatstyle/abc/WeChatStyle-1.8.0-dylib.zip"),
    { GITHUB_TOKEN: "t" },
    null,
    mockFetch
  );
  assert.equal(badId.status, 400);

  const ok = await handleArtifactDownloadProxy(
    new Request("https://naloia.example/download-artifact/wechatstyle/998877/WeChatStyle-1.8.0-dylib.zip"),
    { GITHUB_TOKEN: "t" },
    null,
    mockFetch
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="WeChatStyle-1.8.0-dylib.zip"');
});

test("release link pins the GitHub bytes, not just a reusable tag and filename", async () => {
  const name = "FanqieX-2.1.6-arm64.dylib";
  const body = Uint8Array.of(207, 250, 237, 254, 0, 4, 201, 255);
  const asset = normalizeRelease(PLUGINS[0], {
    tag_name: "v2.1.6-test", assets: [{ name, digest: "sha256:" + sha(body) }]
  }).assets[0];
  assert.equal(asset.sha256, sha(body));
  assert.equal(asset.proxyUrl, "/download/fanqiex/v2.1.6-test/" + sha(body) + "/" + name);
  const url = "https://naloia.example" + asset.proxyUrl;
  const bad = [
    new Response(body.slice(0, 6)),
    new Response(new Uint8Array(body.length)),
    new Response("<html>error</html>"),
    new Response(body, { status: 206 }),
    new Response(body, { headers: { "content-range": "bytes 0-7/9" } })
  ];
  for (const result of bad) {
    const res = await handleDownloadProxy(new Request(url), {}, null, async () => result);
    assert.equal(res.status, 502);
    assert.equal(res.headers.get("content-disposition"), null);
  }
  const redirect = async (to, options) => {
    if (to.startsWith("https://github.com/")) {
      assert.equal(options.redirect, "manual");
      return Response.redirect("https://cdn.example/file");
    }
    assert.equal(options.headers.authorization, undefined);
    return new Response(body);
  };
  const res = await handleDownloadProxy(new Request(url), { GITHUB_TOKEN: "test" }, null, redirect);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), body);
  assert.equal(res.headers.get("x-naloia-sha256"), sha(body));
});

test("range-first download caches only full bytes, supports resumes and HEAD", async t => {
  const body = "0123456789";
  const files = new Map();
  const old = globalThis.caches;
  globalThis.caches = { default: {
    match: async key => files.get(key.url)?.clone(),
    put: async (key, response) => { files.set(key.url, response); }
  } };
  t.after(() => { if (old) globalThis.caches = old; else delete globalThis.caches; });
  const ctx = { waitUntil() {} };
  let loads = 0;
  const origin = async () => { loads++; return new Response(body); };
  const url = "https://naloia.example/download/dye/v1/" + sha(body) + "/Dye_arm64.dylib";
  const get = (headers = {}, method = "GET") =>
    handleDownloadProxy(new Request(url, { headers, method }), {}, ctx, origin);
  const first = await get({ range: "bytes=0-2" });
  assert.equal(first.status, 206);
  assert.equal(first.headers.get("content-range"), "bytes 0-2/10");
  assert.equal(first.headers.get("content-length"), "3");
  const last = await get({ range: "bytes=3-", "if-range": first.headers.get("etag") });
  assert.equal(last.headers.get("x-naloia-cache"), "HIT");
  assert.equal((await first.text()) + (await last.text()), body);
  assert.equal(await (await get({ range: "bytes=-2" })).text(), "89");
  assert.equal(await (await get({ range: "bytes=1-2", "if-range": '"old"' })).text(), body);
  const invalid = await get({ range: "bytes=10-" });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get("content-range"), "bytes */10");
  const head = await get({}, "HEAD");
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal(await head.text(), "");
  assert.equal(await (await get()).text(), body);
  assert.equal(loads, 1);
  const replaced = url.replace(sha(body), sha("replacement"));
  const next = await handleDownloadProxy(new Request(replaced), {}, ctx, async () => new Response("replacement"));
  assert.equal(await next.text(), "replacement");
});

test("a failed release sync cannot offer obsolete built-in binaries", async () => {
  const res = await handleReleasesApi(new Request("https://naloia.example/api/releases"), {}, null,
    async () => new Response(null, { status: 503 }));
  for (const p of (await res.json()).plugins) {
    assert.equal(p.latestTest, null);
    assert.equal(p.latestStable, null);
    assert.equal(p.releases.length, 0);
  }
});
