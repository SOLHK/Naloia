import { isAdminRequest } from "./feedback.js";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_URL_LENGTH = 4096;
const FORMATS = new Map([
  ["mp4", "video/mp4"], ["webm", "video/webm"], ["mov", "video/quicktime"],
  ["m4v", "video/x-m4v"], ["ogv", "video/ogg"]
]);
const MIME_EXTENSIONS = new Map([...FORMATS].map(([ext, mime]) => [mime, ext]));

class VideoError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
  });
}

function allowedUrl(value, env, base) {
  let url;
  if (typeof value !== "string" || value.length > MAX_URL_LENGTH) throw new VideoError("视频链接无效");
  try { url = new URL(value, base); } catch { throw new VideoError("请输入有效的 HTTPS 链接"); }
  const hosts = new Set(String(env.VIDEO_ALLOWED_HOSTS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
  if (!hosts.size) throw new VideoError("请先配置 VIDEO_ALLOWED_HOSTS（已获授权的视频来源域名）", 503);
  // Only explicit, DNS hostnames on HTTPS port 443. No IP literals, credentials, or wildcard hosts.
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname) ||
      /\.(?:local|localhost|internal|test|invalid|example|onion)$/i.test(url.hostname) ||
      !hosts.has(url.hostname)) throw new VideoError("该来源不在已授权域名白名单中", 403);
  url.hash = "";
  return url;
}

function mediaExtension(url) {
  return url.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || "";
}

function mimeType(response) {
  return (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
}

async function cancelBody(response) {
  try { await response.body?.cancel(); } catch {}
}

async function fetchApproved(value, env, fetchImpl, download = false) {
  let url = allowedUrl(value, env);
  for (let i = 0; i < 4; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let response;
    try { response = await fetchImpl(url.href, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "video/*, text/html;q=0.9, application/vnd.apple.mpegurl;q=0.8" },
      signal: download ? controller.signal : AbortSignal.timeout(20000)
    }); } finally { clearTimeout(timer); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await cancelBody(response);
      if (!location) throw new VideoError("来源重定向无效", 502);
      url = allowedUrl(location, env, url);
      continue;
    }
    if (!response.ok || response.status !== 200) {
      await cancelBody(response);
      throw new VideoError(`来源返回 HTTP ${response.status}，无法读取视频；不会绕过来源限制`, 502);
    }
    return { response, url };
  }
  throw new VideoError("来源重定向次数过多", 502);
}

async function readHtml(response) {
  if (Number(response.headers.get("content-length")) > MAX_HTML_BYTES) {
    await cancelBody(response);
    throw new VideoError("网页超过解析大小限制", 413);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, html = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_HTML_BYTES) throw new VideoError("网页超过解析大小限制", 413);
      html += decoder.decode(value, { stream: true });
    }
    return html + decoder.decode();
  } finally {
    try { await reader.cancel(); } catch {}
  }
}

function decodeAttribute(value) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, entity => {
    const raw = entity.slice(1, -1).toLowerCase();
    if (raw.startsWith("#")) {
      const n = raw.startsWith("#x") ? parseInt(raw.slice(2), 16) : Number(raw.slice(1));
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity;
    }
    return { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" }[raw] || entity;
  });
}

function attributes(tag) {
  const result = {};
  for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
    result[match[1].toLowerCase()] = decodeAttribute(match[2] ?? match[3] ?? match[4]);
  }
  return result;
}

export function extractVideoSources(html, pageUrl, env) {
  const clean = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "");
  const results = new Map();
  const add = (raw, declaredType = "") => {
    if (!raw || results.size >= 20) return;
    let url;
    try { url = allowedUrl(raw, env, pageUrl); } catch { return; }
    const type = declaredType.toLowerCase().split(";")[0].trim();
    const ext = mediaExtension(url);
    const hls = ext === "m3u8" || /(?:mpegurl|m3u8)/i.test(type);
    if (!hls && !FORMATS.has(ext) && !MIME_EXTENSIONS.has(type)) return;
    results.set(url.href, { url: url.href, format: hls ? "HLS" : (MIME_EXTENSIONS.get(type) || ext).toUpperCase(), downloadable: !hls });
  };
  for (const match of clean.matchAll(/<video\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const a = attributes(match[0]);
    add(a.src, a.type);
  }
  for (const match of clean.matchAll(/<video\b[^>]*>([\s\S]*?)<\/video\s*>/gi)) {
    for (const source of match[1].matchAll(/<source\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const a = attributes(source[0]);
      add(a.src, a.type);
    }
  }
  for (const match of clean.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const a = attributes(match[0]);
    if (/^(?:og:video(?::(?:url|secure_url))?|twitter:player:stream)$/i.test(a.property || a.name || "")) add(a.content);
  }
  return [...results.values()];
}

export async function handleVideoApi(request, env, fetchImpl = fetch) {
  if (!(await isAdminRequest(request, env))) return json({ error: "仅开发者可使用视频工具，请重新登录" }, 401);
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ error: "不允许跨站请求" }, 403);
  }
  const path = new URL(request.url).pathname;
  try {
    if (!["/api/admin/video/resolve", "/api/admin/video/download"].includes(path)) return json({ error: "Not Found" }, 404);
    const contentType = request.headers.get("content-type") || "";
    if (Number(request.headers.get("content-length")) > 16384) throw new VideoError("请求过大", 413);
    const body = contentType.includes("application/json")
      ? await request.json().catch(() => null)
      : Object.fromEntries(new URLSearchParams(await request.text()));
    if (body?.authorized !== true && body?.authorized !== "true") throw new VideoError("请确认你有权下载此视频");
    const initial = allowedUrl(body.url, env);
    if (mediaExtension(initial) === "m3u8") {
      if (path.endsWith("/download")) throw new VideoError("暂不支持 HLS 分片合并", 415);
      return json({ sources: [{ url: initial.href, format: "HLS", downloadable: false }] });
    }
    const { response, url } = await fetchApproved(initial.href, env, fetchImpl, path.endsWith("/download"));
    const mime = mimeType(response);
    const ext = MIME_EXTENSIONS.get(mime);
    if (path.endsWith("/download")) {
      if (!ext) {
        await cancelBody(response);
        throw new VideoError("来源未返回受支持的视频文件（不支持 HTML、HLS 或受保护流）", 415);
      }
      const headers = new Headers({
        "content-type": mime,
        "content-disposition": `attachment; filename="naloia-video.${ext}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer"
      });
      const length = response.headers.get("content-length");
      if (length && /^\d+$/.test(length)) headers.set("content-length", length);
      return new Response(response.body, { status: 200, headers });
    }
    if (ext || /(?:mpegurl|m3u8)/i.test(mime)) {
      await cancelBody(response);
      return json({ sources: [{ url: url.href, format: ext ? ext.toUpperCase() : "HLS", downloadable: Boolean(ext) }] });
    }
    if (mime !== "text/html" && mime !== "application/xhtml+xml") {
      await cancelBody(response);
      throw new VideoError("未识别到受支持的视频或网页", 415);
    }
    const html = await readHtml(response);
    return json({ sources: extractVideoSources(html, url.href, env) });
  } catch (error) {
    if (error instanceof VideoError) return json({ error: error.message }, error.status);
    return json({ error: "来源访问失败，请检查网络与授权域名配置" }, 502);
  }
}
