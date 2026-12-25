import { isAdminRequest } from "./feedback.js";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_URL_LENGTH = 4096;
const MAX_HLS_SEGMENTS = 5000;
const HLS_BATCH_SIZE = 6;
const MAX_SEGMENT_BYTES = 16 * 1024 * 1024;
const FORMATS = new Map([
  ["mp4", "video/mp4"], ["webm", "video/webm"], ["mov", "video/quicktime"],
  ["m4v", "video/x-m4v"], ["ogv", "video/ogg"], ["mkv", "video/x-matroska"],
  ["avi", "video/x-msvideo"], ["mpeg", "video/mpeg"], ["mpg", "video/mpeg"],
  ["ts", "video/mp2t"], ["flv", "video/x-flv"], ["wmv", "video/x-ms-wmv"],
  ["3gp", "video/3gpp"], ["3g2", "video/3gpp2"]
]);
const MIME_EXTENSIONS = new Map([...FORMATS].map(([ext, mime]) => [mime, ext]));
MIME_EXTENSIONS.set("video/mpeg", "mpeg");
MIME_EXTENSIONS.set("video/avi", "avi");
MIME_EXTENSIONS.set("video/matroska", "mkv");
MIME_EXTENSIONS.set("application/x-matroska", "mkv");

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
  try { url = new URL(value, base); } catch { throw new VideoError("请输入有效的 HTTP 或 HTTPS 链接"); }
  const host = url.hostname.replace(/\.$/, "");
  // No per-source allowlist. Deployed Workers use Cloudflare's outbound public-IP protections;
  // additionally, reject literal addresses, credentials, private names and nonstandard ports here.
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.port ||
      host.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(host) ||
      /\.(?:local|localhost|internal|test|invalid|example|onion|lan|home|arpa)$/i.test(host)) {
    throw new VideoError("请输入公网 HTTP(S) 视频链接（不支持内网地址、IP 直连或非标准端口）", 403);
  }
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

async function fetchPublic(value, env, fetchImpl, download = false) {
  let url = allowedUrl(value, env);
  for (let i = 0; i < 4; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let response;
    try { response = await fetchImpl(url.href, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "*/*" },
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
      const hint = [400,401,403,410].includes(response.status)
        ? "，请检查原始链接是否完整、临时签名是否过期或来源是否允许请求"
        : "，请稍后重试或重新获取视频链接";
      throw new VideoError(`来源返回 HTTP ${response.status}${hint}`, 502);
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
    results.set(url.href, { url: url.href, format: hls ? "HLS" : (MIME_EXTENSIONS.get(type) || ext).toUpperCase(), downloadable: true });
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

function hlsAttributes(line) {
  const out = {};
  for (const m of line.matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) out[m[1]] = m[3] ?? m[2];
  return out;
}

function sequenceIV(sequence) {
  const iv = new Uint8Array(16);
  let n = BigInt(sequence);
  for (let i = 15; i >= 0; i--) { iv[i] = Number(n & 255n); n >>= 8n; }
  return iv;
}

function explicitIV(value) {
  if (!/^0x[0-9a-f]{1,32}$/i.test(value)) throw new VideoError("HLS IV 格式无效", 415);
  const hex = value.slice(2).padStart(32, "0");
  return Uint8Array.from(hex.match(/../g), x => parseInt(x, 16));
}

export async function parseHlsPlaylist(text, pageUrl, env) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines[0] !== "#EXTM3U") throw new VideoError("来源未返回有效的 M3U8 清单", 415);
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
    const attrs = hlsAttributes(lines[i]);
    if (attrs.AUDIO || !lines[i+1] || lines[i+1].startsWith("#")) continue;
    variants.push({url: allowedUrl(lines[i+1],env,pageUrl).href, bandwidth: Number(attrs.BANDWIDTH) || 0});
  }
  if (variants.length) return { variant: variants.sort((a,b) => b.bandwidth-a.bandwidth)[0].url };
  if (lines.some(line => line.startsWith("#EXT-X-STREAM-INF:"))) throw new VideoError("暂不支持音视频分离的 HLS", 415);
  if (!lines.includes("#EXT-X-ENDLIST")) throw new VideoError("仅支持已结束的点播视频，不支持直播", 415);
  if (lines.some(line => /^#EXT-X-(?:BYTERANGE|MAP|DISCONTINUITY|PART|GAP|SKIP|SESSION-KEY)(?::|$)/.test(line))) {
    throw new VideoError("暂不支持 fMP4、字节范围或不连续的 HLS", 415);
  }
  let sequence = 0, key = null, pendingDuration = null, duration = 0;
  const segments = [];
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MEDIA-SEQUENCE:")) {
      const raw = line.slice("#EXT-X-MEDIA-SEQUENCE:".length);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new VideoError("HLS 序号无效",415);
      sequence = Number(raw);
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const attrs = hlsAttributes(line);
      if (attrs.METHOD === "NONE") key = null;
      else if (attrs.METHOD === "AES-128" && (!attrs.KEYFORMAT || attrs.KEYFORMAT === "identity") && attrs.URI) {
        key = { url: allowedUrl(attrs.URI,env,pageUrl).href, iv: attrs.IV ? explicitIV(attrs.IV) : null };
      } else throw new VideoError("此 HLS 使用不支持的加密或 DRM", 415);
    } else if (line.startsWith("#EXTINF:")) {
      pendingDuration = Number(line.slice(8).split(",")[0]);
      if (!Number.isFinite(pendingDuration) || pendingDuration < 0) throw new VideoError("HLS 时长无效",415);
    } else if (!line.startsWith("#")) {
      if (pendingDuration === null || !Number.isSafeInteger(sequence + segments.length)) throw new VideoError("HLS 分片清单无效",415);
      const url = allowedUrl(line,env,pageUrl);
      if (mediaExtension(url) !== "ts") throw new VideoError("当前仅支持 MPEG-TS 分片",415);
      segments.push({url:url.href, key: key ? {url:key.url, iv:key.iv || sequenceIV(sequence+segments.length)} : null});
      duration += pendingDuration;
      pendingDuration = null;
      if (segments.length > MAX_HLS_SEGMENTS) throw new VideoError("视频分片数量超过限制",413);
    }
  }
  if (!segments.length || pendingDuration !== null) throw new VideoError("M3U8 清单不完整",415);
  // Fingerprint stable paths without transient signatures, so batches cannot silently mix different playlists.
  const identity = JSON.stringify([sequence, duration, segments.map(s => {
    const u = new URL(s.url);
    const k = s.key ? new URL(s.key.url) : null;
    return [u.origin+u.pathname,k ? k.origin+k.pathname:null,s.key ? [...s.key.iv]:null];
  })]);
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(identity));
  return {segments, duration, fingerprint:[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("")};
}

async function loadHlsPlan(url, env, fetchImpl, initial = null) {
  let next = url;
  for (let depth = 0; depth < 3; depth++) {
    const fetched = depth === 0 && initial ? initial : await fetchPublic(next,env,fetchImpl);
    const plan = await parseHlsPlaylist(await readHtml(fetched.response),fetched.url.href,env);
    if (!plan.variant) return plan;
    next = plan.variant;
  }
  throw new VideoError("HLS 清单嵌套次数过多",415);
}

function hlsSource(url, plan) {
  return {url,format:"HLS",downloadable:true,segmentCount:plan.segments.length,batchSize:HLS_BATCH_SIZE,
    duration:Math.round(plan.duration),fingerprint:plan.fingerprint};
}

async function readBytes(response, max) {
  if (Number(response.headers.get("content-length")) > max) {
    await cancelBody(response); throw new VideoError("分片大小超过限制",413);
  }
  if (!response.body) throw new VideoError("分片为空",502);
  const reader = response.body.getReader();
  let size = 0;
  const parts = [];
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new VideoError("分片大小超过限制",413);
      parts.push(value);
    }
  } finally { try { await reader.cancel(); } catch {} }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part,offset); offset += part.length; }
  return bytes;
}

async function getTs(segment, env, fetchImpl, keys) {
  let key;
  if (segment.key) {
    key = keys.get(segment.key.url);
    if (!key) {
      const {response} = await fetchPublic(segment.key.url,env,fetchImpl);
      const raw = await readBytes(response,16);
      if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥",502);
      key = await crypto.subtle.importKey("raw",raw,"AES-CBC",false,["decrypt"]);
      keys.set(segment.key.url,key);
    }
  }
  const {response} = await fetchPublic(segment.url,env,fetchImpl);
  let bytes = await readBytes(response,MAX_SEGMENT_BYTES);
  if (key) {
    try { bytes = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:segment.key.iv},key,bytes)); }
    catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
  }
  if (bytes.length < 188 || bytes.length % 188 !== 0 ||
      [0,188,376].some(i => i < bytes.length && bytes[i] !== 0x47)) {
    throw new VideoError("来源返回的分片不是有效 MPEG-TS",415);
  }
  return bytes;
}

async function hlsChunk(plan, body, env, fetchImpl) {
  const start = Number(body.start);
  if (!Number.isSafeInteger(start) || start < 0 || start >= plan.segments.length ||
      start % HLS_BATCH_SIZE !== 0 || body.fingerprint !== plan.fingerprint) {
    throw new VideoError("分片序号无效或清单已变化，请重新解析",409);
  }
  const segments = plan.segments.slice(start,start+HLS_BATCH_SIZE);
  const keys = new Map();
  let index = 0;
  // Fetch the first segment before returning 200, so expired URLs give a readable error.
  const first = await getTs(segments[index++],env,fetchImpl,keys);
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        if (index === 1) { controller.enqueue(first); index++; return; }
        const position = index-1;
        if (position >= segments.length) { controller.close(); return; }
        controller.enqueue(await getTs(segments[position],env,fetchImpl,keys));
        index++;
      } catch (error) { controller.error(error); }
    }
  });
  return new Response(stream,{headers:{"content-type":"video/mp2t","cache-control":"private, no-store",
    "x-content-type-options":"nosniff","x-hls-segments":String(segments.length)}});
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
    if (!["/api/admin/video/resolve", "/api/admin/video/download", "/api/admin/video/hls-chunk"].includes(path)) return json({ error: "Not Found" }, 404);
    const contentType = request.headers.get("content-type") || "";
    if (Number(request.headers.get("content-length")) > 16384) throw new VideoError("请求过大", 413);
    const body = contentType.includes("application/json")
      ? await request.json().catch(() => null)
      : Object.fromEntries(new URLSearchParams(await request.text()));
    const initial = allowedUrl(body?.url, env);
    if (mediaExtension(initial) === "m3u8" || path.endsWith("/hls-chunk")) {
      const plan = await loadHlsPlan(initial.href, env, fetchImpl);
      if (path.endsWith("/hls-chunk")) return await hlsChunk(plan, body, env, fetchImpl);
      if (path.endsWith("/download")) {
        throw new VideoError("请使用网页中的 HLS 下载按钮分批合并", 415);
      }
      return json({ sources: [hlsSource(initial.href, plan)] });
    }
    const { response, url } = await fetchPublic(initial.href, env, fetchImpl, path.endsWith("/download"));
    const mime = mimeType(response);
    const pathExt = mediaExtension(url);
    // Some CDNs serve video files as an attachment instead of declaring video/*.
    const ext = MIME_EXTENSIONS.get(mime) ||
      (["application/octet-stream", "binary/octet-stream", "application/download", ""].includes(mime) && FORMATS.has(pathExt) ? pathExt : null);
    if (/(?:mpegurl|m3u8)/i.test(mime)) {
      const plan = await loadHlsPlan(url.href, env, fetchImpl, { response, url });
      if (path.endsWith("/download")) throw new VideoError("请使用网页中的 HLS 下载按钮分批合并", 415);
      return json({ sources: [hlsSource(initial.href, plan)] });
    }
    if (path.endsWith("/download")) {
      if (!ext) {
        await cancelBody(response);
        throw new VideoError("来源未返回受支持的视频文件（不支持 HTML 或受限制的媒体流）", 415);
      }
      const headers = new Headers({
        "content-type": FORMATS.get(ext),
        "content-disposition": `attachment; filename="naloia-video.${ext}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer"
      });
      const length = response.headers.get("content-length");
      if (length && /^\d+$/.test(length)) headers.set("content-length", length);
      return new Response(response.body, { status: 200, headers });
    }
    if (ext) {
      await cancelBody(response);
      return json({ sources: [{ url: url.href, format: ext.toUpperCase(), downloadable: true }] });
    }
    if (mime !== "text/html" && mime !== "application/xhtml+xml") {
      await cancelBody(response);
      throw new VideoError("未识别到受支持的视频或网页", 415);
    }
    const html = await readHtml(response);
    const sources = extractVideoSources(html, url.href, env);
    return json({ sources });
  } catch (error) {
    if (error instanceof VideoError) return json({ error: error.message }, error.status);
    return json({ error: "来源访问失败，请检查网络或视频链接是否有效" }, 502);
  }
}
