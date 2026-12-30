import { isAdminRequest } from "./feedback.js";
import { VideoError, allowedUrl, mediaExtension, normalizeVideoInput, parseHlsPlaylist, readBytes, retryTransient, transientHttp, responseRetryDelay, validTs } from "../public/video-helpers.js";
export { parseHlsPlaylist };
import { extractPublicDouyinUrls, douyinVideoId } from "./douyin-public.js";
import {issueBatchTickets, redeemBatchTicket, MAX_VIDEO_REQUEST} from "./hls-tickets.js";
const VIDEO_BUILD = "20261230.1";

const MAX_HTML_BYTES = 2 * 1024 * 1024;
const HLS_BATCH_SIZE = 6;
const HLS_SEGMENT_CONCURRENCY = 3;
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

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" }
  });
}

function mimeType(response) {
  return (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
}

async function cancelBody(response) {
  try { await response.body?.cancel(); } catch {}
}

async function fetchPublic(value, env, fetchImpl, download = false, signal = null) {
  let url = allowedUrl(value, env);
  for (let i = 0; i < 4; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    let response;
    try { response = await fetchImpl(url.href, {
      method: "GET",
      redirect: "manual",
      headers: { accept: "*/*" },
      signal: signal ? AbortSignal.any([signal,download ? controller.signal : AbortSignal.timeout(20000)])
        : download ? controller.signal : AbortSignal.timeout(20000)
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
      const error = new VideoError(`来源返回 HTTP ${response.status}${hint}`, 502);
      error.retryable = transientHttp(response.status);
      error.upstreamStatus=response.status;
      error.retryAfterMs=responseRetryDelay(response);
      throw error;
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
  for (const url of extractPublicDouyinUrls(html, pageUrl)) add(url, "video/mp4");
  // Public structured metadata may declare a video content URL even without a file suffix.
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const a = attributes(match[1]);
    if ((a.type || "").toLowerCase() !== "application/ld+json") continue;
    let doc;
    try { doc = JSON.parse(match[2]); } catch { continue; }
    const pending = [doc];
    for (let visited = 0; pending.length && visited < 2000; visited++) {
      const node = pending.pop();
      if (!node || typeof node !== "object") continue;
      const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (types.some(type => typeof type === "string" && /(?:^|[/:])VideoObject$/i.test(type))) {
        const mime = typeof node.encodingFormat === "string" ? node.encodingFormat : "";
        for (const raw of (Array.isArray(node.contentUrl) ? node.contentUrl : [node.contentUrl])) {
          if (typeof raw !== "string") continue;
          add(raw, mime || "video/mp4");
        }
      }
      for (const value of Object.values(node)) if (value && typeof value === "object") pending.push(value);
    }
  }
  return [...results.values()];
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

async function hlsSource(url, plan, env) {
  const batchTickets = await issueBatchTickets(url,plan,HLS_BATCH_SIZE,env.ADMIN_PASSWORD);
  return {url,format:"HLS",downloadable:true,segmentCount:plan.segments.length,batchSize:HLS_BATCH_SIZE,
    duration:Math.round(plan.duration),fingerprint:plan.fingerprint,batchTickets};
}

async function getTs(segment, env, fetchImpl, keys, signal, onThrottle = ()=>{}) {
  return retryTransient(async () => {
    let key;
    if (segment.key) {
      const keyUrl = segment.key.url;
      if (!keys.has(keyUrl)) {
        const pending = (async () => {
          const {response} = await fetchPublic(keyUrl,env,fetchImpl,false,signal);
          const raw = await readBytes(response,16);
          if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥",502);
          return crypto.subtle.importKey("raw",raw,"AES-CBC",false,["decrypt"]);
        })();
        keys.set(keyUrl,pending);
        pending.catch(() => { if(keys.get(keyUrl)===pending) keys.delete(keyUrl); });
      }
      key = await keys.get(keyUrl);
    }
    const {response} = await fetchPublic(segment.url,env,fetchImpl,false,signal);
    let bytes = await readBytes(response,MAX_SEGMENT_BYTES);
    if (key) {
      try { bytes = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:segment.key.iv},key,bytes)); }
      catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
    }
    return validTs(bytes);
  },signal,error=>{
    if(error?.upstreamStatus===429)onThrottle();
    return error?.retryable===true || error?.name==="TimeoutError" || error instanceof TypeError;
  });
}

async function hlsChunk(plan, body, env, fetchImpl, signal) {
  const start = Number(body.start);
  if (!Number.isSafeInteger(start) || start < 0 || start >= plan.segments.length ||
      start % HLS_BATCH_SIZE !== 0 || body.fingerprint !== plan.fingerprint) {
    throw new VideoError("分片序号无效或清单已变化，请重新解析",409);
  }
  return streamHlsBatch(plan.segments.slice(start,start+HLS_BATCH_SIZE),env,fetchImpl,signal);
}

async function streamHlsBatch(segments,env,fetchImpl,signal) {
  const keys = new Map();
  const abort = new AbortController();
  const onAbort = () => abort.abort(signal.reason);
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort",onAbort,{once:true});
  const cleanup = () => signal?.removeEventListener("abort",onAbort);
  const pending = new Map();
  let next = 0, index = 0, concurrency=HLS_SEGMENT_CONCURRENCY;
  // Start three origin requests together and emit their results strictly in playlist order.
  // Resolve errors into values to avoid unhandled rejections if a later segment fails first.
  function fill() {
    while (!abort.signal.aborted && pending.size < concurrency && next < segments.length) {
      const position = next++;
      pending.set(position,getTs(segments[position],env,fetchImpl,keys,abort.signal,()=>{concurrency=1;})
        .then(bytes=>({bytes}),error=>({error})));
    }
  }
  async function take() {
    if (abort.signal.aborted) throw abort.signal.reason;
    const result = await pending.get(index);
    pending.delete(index++);
    if (result.error) throw result.error;
    return result.bytes;
  }
  fill();
  let first;
  try { first = await take(); }
  catch (error) { abort.abort(error); cleanup(); throw error; }
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        if (first) {controller.enqueue(first);first=null;fill();return;}
        if (index >= segments.length) {cleanup();controller.close();return;}
        controller.enqueue(await take());
        fill();
      } catch (error) {abort.abort(error);cleanup();controller.error(error);}
    },
    cancel(reason) {abort.abort(reason);cleanup();}
  },{highWaterMark:0});
  return new Response(stream,{headers:{"content-type":"video/mp2t","cache-control":"private, no-store",
    "x-content-type-options":"nosniff","x-hls-segments":String(segments.length)}});
}

export async function handleVideoApi(request, env, fetchImpl = fetch) {
  if (!(await isAdminRequest(request, env))) return json({ error: "仅开发者可使用视频工具，请重新登录" }, 401);
  const origin = request.headers.get("origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("sec-fetch-site") === "cross-site") {
    return json({ error: "不允许跨站请求" }, 403);
  }
  const path = new URL(request.url).pathname;
  if (path === "/api/admin/video/version") {
    if (request.method !== "GET") return json({error:"Method not allowed"},405);
    return json({isAdmin:true,version:VIDEO_BUILD});
  }
  if (request.method !== "POST") return json({error:"Method not allowed"},405);
  try {
    if (!["/api/admin/video/resolve", "/api/admin/video/download", "/api/admin/video/hls-chunk", "/api/admin/video/hls-segment"].includes(path)) return json({ error: "Not Found" }, 404);
    const contentType = request.headers.get("content-type") || "";
    if (Number(request.headers.get("content-length")) > MAX_VIDEO_REQUEST) throw new VideoError("请求过大",413);
    let raw;
    try {raw=new TextDecoder().decode(await readBytes(request,MAX_VIDEO_REQUEST));}
    catch(error){if(error.status===413)throw new VideoError("请求过大",413);throw error;}
    let body;
    if(contentType.includes("application/json")){
      try {body=JSON.parse(raw);} catch {throw new VideoError("请求格式错误",400);}
    } else body=Object.fromEntries(new URLSearchParams(raw));
    if (path.endsWith("/hls-segment")) {
      const url = allowedUrl(body?.url, env);
      if (mediaExtension(url) !== "ts") throw new VideoError("当前仅支持 MPEG-TS 分片",415);
      let key = null;
      if (body.key !== null && body.key !== undefined) {
        const keyUrl = allowedUrl(body.key?.url,env);
        if (typeof body.key?.iv !== "string" || !/^[a-f0-9]{32}$/i.test(body.key.iv)) throw new VideoError("HLS IV 无效",400);
        key = {url:keyUrl.href,iv:Uint8Array.from(body.key.iv.match(/../g),x=>parseInt(x,16))};
      }
      const bytes = await getTs({url:url.href,key},env,fetchImpl,new Map(),request.signal);
      return new Response(bytes,{headers:{"content-type":"video/mp2t","cache-control":"private, no-store","x-content-type-options":"nosniff"}});
    }
    const initial = allowedUrl(normalizeVideoInput(body?.url), env);
    if (path.endsWith("/hls-chunk") && body.ticket != null) {
      const segments=await redeemBatchTicket(body.ticket,initial.href,Number(body.start),body.fingerprint,HLS_BATCH_SIZE,env);
      if(segments) return await streamHlsBatch(segments,env,fetchImpl,request.signal);
    }
    if (mediaExtension(initial) === "m3u8" || path.endsWith("/hls-chunk")) {
      const plan = await loadHlsPlan(initial.href, env, fetchImpl);
      if (path.endsWith("/hls-chunk")) return await hlsChunk(plan, body, env, fetchImpl, request.signal);
      if (path.endsWith("/download")) {
        throw new VideoError("请使用网页中的 HLS 下载按钮分批合并", 415);
      }
      return json({ sources: [await hlsSource(initial.href, plan, env)] });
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
      return json({ sources: [await hlsSource(initial.href, plan, env)] });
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
    const douyinId = douyinVideoId(url.href);
    if (!sources.length && douyinId) {
      // Try the other public representation of the same work, without a private API or client signature.
      const alternate = url.hostname.endsWith("iesdouyin.com")
        ? `https://www.douyin.com/video/${douyinId}`
        : `https://www.iesdouyin.com/share/video/${douyinId}/`;
      try {
        const alt = await fetchPublic(alternate,env,fetchImpl);
        if (douyinVideoId(alt.url.href) !== douyinId || !["text/html","application/xhtml+xml"].includes(mimeType(alt.response))) {
          await cancelBody(alt.response);
        } else {
          const altSources = extractVideoSources(await readHtml(alt.response),alt.url.href,env);
          if (altSources.length) return json({sources:altSources,pageUrl:alt.url.href});
        }
      } catch {
        // Original public page is still usable; keep the normal no-sources result.
      }
    }
    return json({ sources, pageUrl: url.href });
  } catch (error) {
    if (error instanceof VideoError) return json({ error: error.message, ...(error.retryable === true ? {retryable:true} : {}),
      ...(error.upstreamStatus ? {upstreamStatus:error.upstreamStatus,retryAfterMs:error.retryAfterMs} : {}) }, error.status);
    return json({ error: "来源访问失败，请检查网络或视频链接是否有效" }, 502);
  }
}
