import test from "node:test";
import assert from "node:assert/strict";
import { classifyAsset, isInstallableAsset, normalizeRelease, buildFallbackPluginData, PLUGINS } from "../src/plugins.js";
import {
  handleReleasesApi,
  handleDownloadProxy,
  handleArtifactDownloadProxy
} from "../src/worker.js";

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

test("Honggo shows Chinese release changes without build metadata or English fallback text", () => {
  const honggo = PLUGINS.find(p => p.id === "honggo");
  const body = "- 修复横屏标题。\r\nSource commit: abc\r\n- 调整按钮间距。\r\n\r\n---\r\n构建信息";
  assert.equal(normalizeRelease(honggo, { body }).body, "- 修复横屏标题。\n- 调整按钮间距。");
  assert.equal(normalizeRelease(honggo, { body: "Honggo testing build." }).body, "该版本暂未提供中文更新日志。");
  assert.equal(normalizeRelease({ id: "dye" }, { body }).body, body);
  for (const release of buildFallbackPluginData(honggo).releases) {
    assert.doesNotMatch(release.body, /[A-Za-z]|暂未/);
  }
});

test("Honggo test artifacts display the Chinese change without commit or CI boilerplate", async () => {
  const mock = async url => {
    if (!url.includes("SOLHK/Honggo/")) return new Response("", {status: 404});
    if (url.includes("/releases")) return Response.json([{
      tag_name: "v2.0.2", published_at: "2026-12-28T00:00:00Z", assets: [{name:"Honggo-2.0.2.dylib"}]
    }]);
    if (url.includes("/artifacts")) return Response.json({artifacts: [{id: 1, name: "Honggo-2.0.3"}]});
    return Response.json({workflow_runs: [{
      id: 123, updated_at: "2026-12-29T00:00:00Z",
      head_commit: {message: "Honggo 2.0.3 修复横屏剧名下移 [fast-ci] [intel-ci]"}
    }]});
  };
  const response = await handleReleasesApi(new Request("https://straa.cn/api/releases"), {GITHUB_TOKEN: "token"}, null, mock);
  const {latest} = (await response.json()).plugins.find(plugin => plugin.id === "honggo");
  assert.equal(latest.sourceType, "actions");
  assert.match(latest.body, /修复横屏剧名下移/);
  assert.doesNotMatch(latest.body, /[a-z]/i);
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
  const mockFetch = async () => new Response("binary-bytes", {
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

test("release downloads recover from GitHub web rate limits by exact tag and asset", async () => {
  const tag = "Dye_3.4.4";
  const filename = `${tag}_arm64.dylib`;
  const url = `https://naloia.example/download/dye/${tag}/${filename}`;
  const repo = "SOLHK/DYe";
  const api = `https://api.github.com/repos/${repo}/releases`;
  const cdn = "https://release-assets.githubusercontent.com/example";
  const header = { "content-type": "application/octet-stream", "content-length": "12" };
  const mockFetch = async (upstream, options) => {
    if (upstream === `https://github.com/${repo}/releases/download/${tag}/${filename}`) {
      assert.equal(options.method, "GET");
      return new Response(null, { status: 429 });
    }
    if (upstream === `${api}/tags/${tag}`) {
      assert.equal(options.headers.authorization, "Bearer test-token");
      return Response.json({ assets: [
        { id: 1, name: `${tag}_arm64e.dylib`, state: "uploaded" },
        { id: 2, name: filename, state: "uploaded", size: 12 }
      ] });
    }
    if (upstream === `${api}/assets/2`) {
      assert.equal(options.headers.accept, "application/octet-stream");
      assert.equal(options.method, "GET");
      return new Response(null, { status: 302, headers: { location: cdn } });
    }
    assert.equal(upstream, cdn);
    assert.equal(options.headers.authorization, undefined);
    return new Response("binary-bytes", { headers: header });
  };
  const env = { GITHUB_TOKEN: "test-token" };
  const download = await handleDownloadProxy(new Request(url), env, null, mockFetch);
  assert.equal(download.status, 200);
  assert.equal(await download.text(), "binary-bytes");
  const head = await handleDownloadProxy(new Request(url, { method: "HEAD" }), env, null, (upstream, options) => {
    assert.equal(upstream, `${api}/tags/${tag}`);
    return mockFetch(upstream, options);
  });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "12");
  assert.equal(head.body, null);
});

test("release downloads report sustained throttling as temporary and uncacheable", async () => {
  const response = await handleDownloadProxy(
    new Request("https://naloia.example/download/dye/Dye_3.4.4/Dye_3.4.4_arm64.dylib"),
    {},
    null,
    async () => new Response(null, { status: 429, headers: { "retry-after": "60" } })
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "Upstream release download unavailable", status: 429 });
});

test("handleArtifactDownloadProxy validates allowlist and token", async () => {
  const mockFetch = async () => new Response("zip-bytes", {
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
