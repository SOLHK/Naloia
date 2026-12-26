import {
  SITE,
  PLUGINS,
  normalizeRelease,
  selectChannelReleases,
  buildFallbackPluginData,
  buildPluginLinks,
  buildArtifactDownloadPath,
  assetSHA256,
  isInstallableAsset,
  isPluginArtifact
} from "./plugins.js";
import { cleanupExpiredAttachments, handleAdminAuth, handleUserAuth, handleFeedbackApi } from "./feedback.js";

import { handleVideoApi } from "./video.js";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._+-]+$/;
const NUMERIC_ID_RE = /^[0-9]+$/;
const API_CACHE_TTL_SECONDS = 240;
const DOWNLOAD_CACHE_TTL_SECONDS = 86400;

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders
    }
  });
}

function githubHeaders(env) {
  const headers = {
    "user-agent": "Naloia-Release-Hub/2.0",
    "accept": "application/vnd.github+json"
  };
  if (env && env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }
  return headers;
}

function extractVersionCore(text) {
  const m = String(text || "").match(/(\d+\.\d+(?:\.\d+)?)/);
  return m ? m[1] : "";
}

function compareSemverCore(a, b) {
  if (!a || !b) return 0;
  const pa = a.split(".").map((n) => Number(n) || 0);
  const pb = b.split(".").map((n) => Number(n) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function extractVersionLabel(text, fallbackTag) {
  const m = String(text || "").match(/(\d+\.\d+(?:\.\d+)?(?:[-._]?(?:test|beta\d*|rc\d*))?)/i);
  return m ? `${m[1]}-test` : fallbackTag;
}

async function fetchLatestTestActionBuild(plugin, latestRelease, env, fetchImpl) {
  const branch = plugin.testBranch || "test";
  const headers = githubHeaders(env);
  const latestReleaseDateMs = latestRelease ? Date.parse(latestRelease.publishedAt || "") || 0 : 0;
  const latestReleaseVer = latestRelease ? extractVersionCore(latestRelease.tag || latestRelease.name) : "";

  try {
    const runsRes = await fetchImpl(
      `https://api.github.com/repos/${plugin.repo}/actions/runs?branch=${encodeURIComponent(branch)}&status=success&per_page=1`,
      { headers }
    );
    if (!runsRes.ok) return null;
    const runsData = await runsRes.json();
    const run = Array.isArray(runsData.workflow_runs) ? runsData.workflow_runs[0] : null;
    if (!run || !run.id) return null;

    const runDateMs = Date.parse(run.updated_at || run.created_at || "") || 0;
    // Only synthesize a CI test build when the test branch Actions run is meaningfully newer (> 5 min) than the latest Release.
    if (latestReleaseDateMs && runDateMs <= latestReleaseDateMs + 5 * 60 * 1000) {
      return null;
    }

    const artRes = await fetchImpl(
      `https://api.github.com/repos/${plugin.repo}/actions/runs/${run.id}/artifacts`,
      { headers }
    );
    if (!artRes.ok) return null;
    const artData = await artRes.json();
    const artifacts = Array.isArray(artData.artifacts)
      ? artData.artifacts.filter((a) => a && !a.expired && isPluginArtifact(a.name))
      : [];

    if (artifacts.length === 0) return null;

    const primary = artifacts[0];
    const runVer = extractVersionCore(`${run.name || ""} ${primary.name || ""}`);
    // Do not downgrade a rich Release (direct .dylib + .deb) to a CI .zip when it's the exact same version.
    if (latestReleaseVer && runVer && compareSemverCore(runVer, latestReleaseVer) <= 0) {
      return null;
    }

    const hasToken = Boolean(env && env.GITHUB_TOKEN);
    const filename = primary.name.endsWith(".zip") ? primary.name : `${primary.name}.zip`;
    const tag = extractVersionLabel(run.name || primary.name, `test-${String(run.head_sha || "").slice(0, 7)}`);

    return {
      id: primary.id,
      tag,
      name: run.name || primary.name,
      publishedAt: run.updated_at || run.created_at || "",
      runUrl: run.html_url || buildPluginLinks(plugin).actionsUrl,
      branchUrl: buildPluginLinks(plugin).testBranchUrl,
      commitSha: String(run.head_sha || "").slice(0, 7),
      commitMessage: (run.head_commit && run.head_commit.message ? String(run.head_commit.message).split(/\r?\n/)[0] : ""),
      artifactName: filename,
      sha256: assetSHA256(primary.digest),
      size: Number(primary.size_in_bytes) || 0,
      proxyAvailable: hasToken,
      proxyUrl: hasToken ? buildArtifactDownloadPath(plugin.id, primary.id, filename, primary.digest) : null
    };
  } catch {
    return null;
  }
}

async function fetchPluginReleases(plugin, env, fetchImpl = fetch) {
  const headers = githubHeaders(env);

  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${plugin.repo}/releases?per_page=20`,
      { headers }
    );
    if (!res.ok) {
      return buildFallbackPluginData(plugin);
    }

    const rawList = await res.json();
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return buildFallbackPluginData(plugin);
    }

    const normalized = rawList
      .filter((r) => r && !r.draft && (r.tag_name || r.tag))
      .map((r) => normalizeRelease(plugin, r))
      .filter((r) => r.assets.length > 0);

    if (normalized.length === 0) {
      return buildFallbackPluginData(plugin);
    }

    let { sorted, latestTest, latestStable } = selectChannelReleases(normalized);

    // If all top 20 releases are prereleases (e.g. active test stream on DYe), fetch /releases/latest for the stable channel.
    if (!sorted.some((r) => r.channel === "stable")) {
      try {
        const stableRes = await fetchImpl(
          `https://api.github.com/repos/${plugin.repo}/releases/latest`,
          { headers }
        );
        if (stableRes.ok) {
          const rawStable = await stableRes.json();
          const stableNorm = normalizeRelease(plugin, rawStable);
          if (stableNorm.assets.length > 0 && !sorted.some((r) => r.tag === stableNorm.tag)) {
            sorted.push(stableNorm);
            latestStable = stableNorm;
          }
        }
      } catch {
        // Keep latestTest as fallback if no stable release exists.
      }
    }

    const testBuild = await fetchLatestTestActionBuild(plugin, latestTest, env, fetchImpl);

    const releases = [...sorted];
    let effectiveLatestTest = latestTest;

    // If a newer test-branch CI artifact is directly proxyable, surface it as a synthetic release entry at the top of the test stream.
    if (testBuild && testBuild.proxyAvailable && testBuild.proxyUrl) {
      const ciRelease = {
        tag: testBuild.tag,
        name: `${plugin.name} ${testBuild.tag.replace(/-test$/i, "")} (test CI)`,
        publishedAt: testBuild.publishedAt,
        prerelease: true,
        channel: "test",
        sourceType: "actions",
        htmlUrl: testBuild.runUrl,
        body: testBuild.commitMessage
          ? `来自 ${plugin.testBranch || "test"} 分支最新 Actions 构建（commit ${testBuild.commitSha}）：\n${testBuild.commitMessage}\n\n注：GitHub Actions 产物为 .zip 压缩包，解压后即可获得内部 .dylib。`
          : `来自 ${plugin.testBranch || "test"} 分支最新 Actions 构建（commit ${testBuild.commitSha}），解压 .zip 后即可获得内部 .dylib。`,
        assets: [
          {
            name: testBuild.artifactName,
            sha256: testBuild.sha256,
            size: testBuild.size,
            kind: "archive",
            label: "Test CI 产物 .zip",
            env: "解压获取 .dylib",
            priority: 1,
            proxyUrl: testBuild.proxyUrl,
            githubUrl: testBuild.runUrl
          }
        ]
      };
      releases.unshift(ciRelease);
      effectiveLatestTest = ciRelease;
    }

    const links = buildPluginLinks(plugin);

    return {
      id: plugin.id,
      code: plugin.code,
      name: plugin.name,
      repo: plugin.repo,
      testBranch: plugin.testBranch || "test",
      ...links,
      hostApp: plugin.hostApp,
      hostCompat: plugin.hostCompat,
      accent: plugin.accent,
      summary: plugin.summary,
      highlights: plugin.highlights,
      source: "github",
      latest: effectiveLatestTest,
      latestTest: effectiveLatestTest,
      latestStable,
      testBuild,
      releases
    };
  } catch {
    return buildFallbackPluginData(plugin);
  }
}

export async function handleReleasesApi(request, env, ctx, fetchImpl = fetch) {
  const url = new URL(request.url);
  const bypassCache = url.searchParams.get("refresh") === "1";
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(`${url.origin}/api/releases?v=3`, { method: "GET" });

  if (cache && !bypassCache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const plugins = await Promise.all(
    PLUGINS.map((plugin) => fetchPluginReleases(plugin, env, fetchImpl))
  );

  const payload = {
    site: SITE,
    syncedAt: new Date().toISOString(),
    hasArtifactProxyToken: Boolean(env && env.GITHUB_TOKEN),
    plugins
  };

  const response = jsonResponse(payload, 200, {
    "cache-control": `public, max-age=${API_CACHE_TTL_SECONDS}, s-maxage=${API_CACHE_TTL_SECONDS}`
  });

  if (cache && ctx && plugins.every(p => p.source === "github")) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

async function fetchFollowSignedRedirect(upstreamUrl, headers, method, fetchImpl) {
  // Step 1: Hit GitHub with optional Authorization, do not auto-follow so we don't leak/stall auth on CDN blob redirects.
  const first = await fetchImpl(upstreamUrl, {
    method,
    headers,
    redirect: "manual"
  });

  if (first.status >= 300 && first.status < 400) {
    const location = first.headers.get("location");
    if (location) {
      return fetchImpl(location, {
        method,
        headers: { "user-agent": "Naloia-Release-Hub/2.0" },
        redirect: "follow",
        cf: { cacheTtl: 0 }
      });
    }
  }

  return first;
}

// Serve ranges only from a complete, verified file. A resumed transfer must
// never populate the full-file cache with a fragment.
async function sendPluginBytes(request, response) {
  const headers = new Headers(response.headers);
  if (request.method === "HEAD") return new Response(null, { headers });
  const range = request.headers.get("range");
  const ifRange = request.headers.get("if-range");
  if (!range || (ifRange && ifRange !== headers.get("etag"))) return response;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return response;

  const size = Number(headers.get("content-length"));
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { "content-range": "bytes */" + size } });
  }
  headers.set("content-range", "bytes " + start + "-" + end + "/" + size);
  headers.set("content-length", String(end - start + 1));
  const data = await response.arrayBuffer();
  return new Response(new Uint8Array(data, start, end - start + 1), { status: 206, headers });
}

async function verifiedPlugin(request, env, ctx, fetchImpl, plugin, ref, filename, hash, artifact) {
  const repo = "https://api.github.com/repos/" + plugin.repo;
  const escaped = encodeURIComponent(ref);
  // Old links have no digest. Resolve the current release before looking in the cache.
  if (!hash) {
    const metadataUrl = repo + (artifact ? "/actions/artifacts/" : "/releases/tags/") + escaped;
    const meta = await fetchImpl(metadataUrl, { headers: githubHeaders(env) });
    if (!meta.ok) return jsonResponse({ error: "Asset metadata unavailable" }, meta.status === 404 ? 404 : 502);
    const data = await meta.json();
    const asset = artifact ? data : data.assets?.find(a => a.name === filename);
    if (!asset) return jsonResponse({ error: "Unknown asset" }, 404);
    hash = assetSHA256(asset.digest);
    if (!hash) return jsonResponse({ error: "Missing GitHub SHA-256" }, 502);
  }
  const url = new URL(request.url);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(url.origin + url.pathname + "?verified=" + hash);
  const cached = cache && await cache.match(key);
  if (cached && cached.status === 200 && cached.headers.get("x-naloia-sha256") === hash) {
    const hit = new Response(cached.body, cached);
    hit.headers.set("x-naloia-cache", "HIT");
    return sendPluginBytes(request, hit);
  }

  const source = artifact ? repo + "/actions/artifacts/" + escaped + "/zip"
    : "https://github.com/" + plugin.repo + "/releases/download/" + escaped + "/" + encodeURIComponent(filename);
  const upstream = await fetchFollowSignedRedirect(source, githubHeaders(env), "GET", fetchImpl);
  if (upstream.status !== 200 || upstream.headers.has("content-range")) {
    return jsonResponse({ error: "Complete GitHub asset unavailable" }, upstream.status === 404 ? 404 : 502);
  }
  let bytes;
  try {
    bytes = await upstream.arrayBuffer();
  } catch {
    return jsonResponse({ error: "Incomplete download" }, 502);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const actual = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, "0")).join("");
  if (!bytes.byteLength || actual !== hash) {
    return jsonResponse({ error: "GitHub asset changed or incomplete. Refresh the release list." }, 502,
      { "cache-control": "no-store" });
  }
  const response = new Response(bytes, { headers: {
    "content-type": artifact ? "application/zip" : "application/octet-stream",
    "content-length": String(bytes.byteLength),
    "content-disposition": 'attachment; filename="' + filename + '"',
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    "etag": '"' + hash + '"',
    "cache-control": "public, max-age=0, s-maxage=" + DOWNLOAD_CACHE_TTL_SECONDS + ", no-transform",
    "x-naloia-sha256": hash,
    "x-naloia-cache": "MISS"
  } });
  if (cache && ctx) ctx.waitUntil(cache.put(key, response.clone()));
  return sendPluginBytes(request, response);
}

export async function handleDownloadProxy(request, env, ctx = null, fetchImpl = fetch) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  if (![4, 5].includes(parts.length) || parts[0] !== "download") {
    return jsonResponse({ error: "Invalid download path" }, 400);
  }

  let pluginId;
  let tag;
  let filename;
  try {
    pluginId = decodeURIComponent(parts[1]);
    tag = decodeURIComponent(parts[2]);
    filename = decodeURIComponent(parts.at(-1));
  } catch {
    return jsonResponse({ error: "Malformed URL encoding" }, 400);
  }

  const plugin = PLUGINS.find((p) => p.id === pluginId);
  if (!plugin) {
    return jsonResponse({ error: "Unknown plugin" }, 404);
  }

  if (
    !SAFE_SEGMENT_RE.test(tag) ||
    (parts.length === 5 && !/^[0-9a-f]{64}$/.test(parts[3])) ||
    !SAFE_SEGMENT_RE.test(filename) ||
    tag.includes("..") ||
    filename.includes("..") ||
    !isInstallableAsset(filename)
  ) {
    return jsonResponse({ error: "Invalid asset request" }, 400);
  }

  if (/\.dylib$/i.test(filename)) {
    return verifiedPlugin(request, env, ctx, fetchImpl, plugin, tag, filename, parts.length === 5 ? parts[3] : "", false);
  }
  if (parts.length !== 4) return jsonResponse({ error: "Invalid asset path" }, 400);
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const cacheKey = new Request(url.origin + url.pathname, { method: "GET" });

  if (cache && request.method === "GET") {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set("x-naloia-cache", "HIT");
      return new Response(cached.body, { status: cached.status, headers: hitHeaders });
    }
  }

  const upstreamUrl = `https://github.com/${plugin.repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
  const upstreamHeaders = {
    "user-agent": "Naloia-Release-Hub/2.0"
  };
  if (env && env.GITHUB_TOKEN) {
    upstreamHeaders.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }

  const upstream = await fetchFollowSignedRedirect(
    upstreamUrl,
    upstreamHeaders,
    request.method === "HEAD" ? "HEAD" : "GET",
    fetchImpl
  );

  if (upstream.status !== 200) {
    return jsonResponse(
      { error: "Upstream release asset not found", status: upstream.status },
      upstream.status === 404 ? 404 : 502
    );
  }

  const headers = new Headers();
  headers.set("content-type", upstream.headers.get("content-type") || "application/octet-stream");
  const contentLength = upstream.headers.get("content-length");
  if (contentLength) {
    headers.set("content-length", contentLength);
  }
  const etag = upstream.headers.get("etag");
  if (etag) {
    headers.set("etag", etag);
  }
  headers.set("content-disposition", `attachment; filename="${filename}"`);
  headers.set("cache-control", `public, max-age=${DOWNLOAD_CACHE_TTL_SECONDS}, s-maxage=${DOWNLOAD_CACHE_TTL_SECONDS}, immutable`);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-naloia-cache", "MISS");

  const response = new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers
  });

  if (cache && request.method === "GET" && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

export async function handleArtifactDownloadProxy(request, env, ctx = null, fetchImpl = fetch) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  if (![4, 5].includes(parts.length) || parts[0] !== "download-artifact") {
    return jsonResponse({ error: "Invalid artifact download path" }, 400);
  }

  let pluginId;
  let artifactId;
  let filename;
  try {
    pluginId = decodeURIComponent(parts[1]);
    artifactId = decodeURIComponent(parts[2]);
    filename = decodeURIComponent(parts.at(-1));
  } catch {
    return jsonResponse({ error: "Malformed URL encoding" }, 400);
  }

  const plugin = PLUGINS.find((p) => p.id === pluginId);
  if (!plugin) {
    return jsonResponse({ error: "Unknown plugin" }, 404);
  }

  if (
    !NUMERIC_ID_RE.test(artifactId) ||
    (parts.length === 5 && !/^[0-9a-f]{64}$/.test(parts[3])) ||
    !SAFE_SEGMENT_RE.test(filename) ||
    filename.includes("..") ||
    !filename.toLowerCase().endsWith(".zip")
  ) {
    return jsonResponse({ error: "Invalid artifact request" }, 400);
  }

  if (!env || !env.GITHUB_TOKEN) {
    return jsonResponse(
      {
        error: "GITHUB_TOKEN secret is required to proxy GitHub Actions artifacts",
        actionsUrl: buildPluginLinks(plugin).actionsUrl
      },
      503
    );
  }

  return verifiedPlugin(request, env, ctx, fetchImpl, plugin, artifactId, filename, parts.length === 5 ? parts[3] : "", true);
}

export default {
  async scheduled(controller, env) {
    const { cleaned } = await cleanupExpiredAttachments(env, controller.scheduledTime);
    console.log(`Expired feedback attachments cleared from ${cleaned} ticket(s)`);
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/releases") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      return handleReleasesApi(request, env, ctx);
    }

    if (url.pathname.startsWith("/api/admin/video/")) {
      return handleVideoApi(request, env);
    }

    if (url.pathname.startsWith("/api/admin/")) {
      return handleAdminAuth(request, env);
    }

    if (url.pathname.startsWith("/api/auth/")) {
      return handleUserAuth(request, env);
    }

    if (url.pathname === "/api/feedback" || url.pathname.startsWith("/api/feedback/")) {
      return handleFeedbackApi(request, env);
    }

    if (url.pathname.startsWith("/download/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      return handleDownloadProxy(request, env, ctx);
    }

    if (url.pathname.startsWith("/download-artifact/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      return handleArtifactDownloadProxy(request, env, ctx);
    }

    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  }
};

