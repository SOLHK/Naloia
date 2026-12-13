import {
  SITE,
  PLUGINS,
  normalizeRelease,
  buildFallbackPluginData,
  isInstallableAsset
} from "./plugins.js";

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._+-]+$/;
const API_CACHE_TTL_SECONDS = 300;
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

async function fetchPluginReleases(plugin, env, fetchImpl = fetch) {
  const headers = {
    "user-agent": "Naloia-Release-Hub/1.0",
    "accept": "application/vnd.github+json"
  };
  if (env && env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }

  try {
    const res = await fetchImpl(
      `https://api.github.com/repos/${plugin.repo}/releases?per_page=8`,
      { headers }
    );
    if (!res.ok) {
      return buildFallbackPluginData(plugin);
    }

    const rawList = await res.json();
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return buildFallbackPluginData(plugin);
    }

    const releases = rawList
      .filter((r) => r && !r.draft && (r.tag_name || r.tag))
      .map((r) => normalizeRelease(plugin, r))
      .filter((r) => r.assets.length > 0);

    if (releases.length === 0) {
      return buildFallbackPluginData(plugin);
    }

    const latestStable = releases.find((r) => !r.prerelease) || releases[0];

    return {
      id: plugin.id,
      code: plugin.code,
      name: plugin.name,
      repo: plugin.repo,
      repoUrl: `https://github.com/${plugin.repo}`,
      hostApp: plugin.hostApp,
      hostCompat: plugin.hostCompat,
      swatch: plugin.swatch,
      summary: plugin.summary,
      highlights: plugin.highlights,
      source: "github",
      latest: latestStable,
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
  const cacheKey = new Request(`${url.origin}/api/releases`, { method: "GET" });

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
    plugins
  };

  const response = jsonResponse(payload, 200, {
    "cache-control": `public, max-age=${API_CACHE_TTL_SECONDS}, s-maxage=${API_CACHE_TTL_SECONDS}`
  });

  if (cache && ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

export async function handleDownloadProxy(request, env, fetchImpl = fetch) {
  const url = new URL(request.url);
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 4 || parts[0] !== "download") {
    return jsonResponse({ error: "Invalid download path" }, 400);
  }

  let pluginId;
  let tag;
  let filename;
  try {
    pluginId = decodeURIComponent(parts[1]);
    tag = decodeURIComponent(parts[2]);
    filename = decodeURIComponent(parts[3]);
  } catch {
    return jsonResponse({ error: "Malformed URL encoding" }, 400);
  }

  const plugin = PLUGINS.find((p) => p.id === pluginId);
  if (!plugin) {
    return jsonResponse({ error: "Unknown plugin" }, 404);
  }

  if (
    !SAFE_SEGMENT_RE.test(tag) ||
    !SAFE_SEGMENT_RE.test(filename) ||
    tag.includes("..") ||
    filename.includes("..") ||
    !isInstallableAsset(filename)
  ) {
    return jsonResponse({ error: "Invalid asset request" }, 400);
  }

  const upstreamUrl = `https://github.com/${plugin.repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
  const upstreamHeaders = {
    "user-agent": "Naloia-Release-Hub/1.0"
  };
  if (env && env.GITHUB_TOKEN) {
    upstreamHeaders.authorization = `Bearer ${env.GITHUB_TOKEN}`;
  }

  const upstream = await fetchImpl(upstreamUrl, {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    headers: upstreamHeaders,
    redirect: "follow"
  });

  if (!upstream.ok) {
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
  headers.set("content-disposition", `attachment; filename="${filename}"`);
  headers.set("cache-control", `public, max-age=${DOWNLOAD_CACHE_TTL_SECONDS}`);
  headers.set("x-content-type-options", "nosniff");

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/api/releases") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      return handleReleasesApi(request, env, ctx);
    }

    if (url.pathname.startsWith("/download/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }
      return handleDownloadProxy(request, env);
    }

    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  }
};
