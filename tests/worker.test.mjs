import test from "node:test";
import assert from "node:assert/strict";
import { classifyAsset, isInstallableAsset, PLUGINS } from "../src/plugins.js";
import { handleReleasesApi, handleDownloadProxy } from "../src/worker.js";

test("isInstallableAsset filters checksum and metadata files", () => {
  assert.equal(isInstallableAsset("FanqieX-2.0.3.dylib"), true);
  assert.equal(isInstallableAsset("Dye_2.0.3_arm64-rootless.deb"), true);
  assert.equal(isInstallableAsset("FanqieX-2.0.3.framework.zip"), true);
  assert.equal(isInstallableAsset("SHA256SUMS.txt"), false);
  assert.equal(isInstallableAsset("SHA256SUMS-formats.txt"), false);
  assert.equal(isInstallableAsset("VERIFICATION.json"), false);
  assert.equal(isInstallableAsset("BUILD-ENVIRONMENT.json"), false);
  assert.equal(isInstallableAsset("VERSION"), false);
  assert.equal(isInstallableAsset("source-commit.txt"), false);
});

test("classifyAsset categorizes dylib and deb variants by priority", () => {
  assert.equal(classifyAsset("FanqieX-2.0.3.dylib").kind, "dylib");
  assert.equal(classifyAsset("FanqieX-2.0.3-rootless.deb").kind, "rootless");
  assert.equal(classifyAsset("Dye_2.0.3_arm64e-roothide.deb").kind, "roothide");
  assert.equal(classifyAsset("Dye_2.0.3_arm-rootful.deb").kind, "rootful");
  assert.equal(classifyAsset("FanqieX-2.0.3.framework.zip").kind, "framework");
});

test("handleReleasesApi aggregates GitHub releases and falls back gracefully on error", async () => {
  const mockFetch = async (url) => {
    if (url.includes("SOLHK/FanqieX")) {
      return new Response(
        JSON.stringify([
          {
            tag_name: "v2.1.0",
            name: "FanqieX 2.1.0",
            published_at: "2026-12-13T00:00:00Z",
            prerelease: false,
            html_url: "https://github.com/SOLHK/FanqieX/releases/tag/v2.1.0",
            body: "Test release notes",
            assets: [
              { name: "SHA256SUMS.txt", size: 100, browser_download_url: "https://example.com/sha" },
              { name: "FanqieX-2.1.0.dylib", size: 2048000, browser_download_url: "https://example.com/fq.dylib" }
            ]
          }
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    return new Response("rate limited", { status: 403 });
  };

  const req = new Request("https://naloia.example/api/releases");
  const res = await handleReleasesApi(req, {}, null, mockFetch);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.plugins.length, PLUGINS.length);

  const fq = data.plugins.find((p) => p.id === "fanqiex");
  assert.equal(fq.source, "github");
  assert.equal(fq.latest.tag, "v2.1.0");
  assert.equal(fq.latest.assets.length, 1);
  assert.equal(fq.latest.assets[0].proxyUrl, "/download/fanqiex/v2.1.0/FanqieX-2.1.0.dylib");

  const hg = data.plugins.find((p) => p.id === "honggo");
  assert.equal(hg.source, "fallback");
  assert.equal(hg.latest.tag, "v1.6.2");
});

test("handleDownloadProxy enforces plugin allowlist and safe filenames", async () => {
  const mockFetch = async () => new Response("binary-bytes", {
    status: 200,
    headers: { "content-type": "application/octet-stream", "content-length": "12" }
  });

  const unknownPlugin = await handleDownloadProxy(
    new Request("https://naloia.example/download/evil/v1/a.dylib"),
    {},
    mockFetch
  );
  assert.equal(unknownPlugin.status, 404);

  const traversal = await handleDownloadProxy(
    new Request("https://naloia.example/download/fanqiex/v2.0.3/..%2Fsecret.dylib"),
    {},
    mockFetch
  );
  assert.equal(traversal.status, 400);

  const nonInstallable = await handleDownloadProxy(
    new Request("https://naloia.example/download/fanqiex/v2.0.3/SHA256SUMS.txt"),
    {},
    mockFetch
  );
  assert.equal(nonInstallable.status, 400);

  const ok = await handleDownloadProxy(
    new Request("https://naloia.example/download/fanqiex/v2.0.3/FanqieX-2.0.3.dylib"),
    {},
    mockFetch
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="FanqieX-2.0.3.dylib"');
  assert.equal(await ok.text(), "binary-bytes");
});
