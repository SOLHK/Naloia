// Shared pure video parsing and limits, used by Worker and developer-only browser mode.
const MAX_URL_LENGTH = 4096;
const MAX_HLS_SEGMENTS = 5000;
async function cancelBody(response) {
  try { await response.body?.cancel(); } catch {}
}

export function normalizeVideoInput(value) {
  if (typeof value !== "string" || value.length > 8192) throw new VideoError("请输入完整的视频链接或分享文案");
  const text = value.trim();
  if (/^https?:\/\/[^\s<>"']+$/i.test(text)) return allowedUrl(text).href;
  const match = text.match(/https?:\/\/[^\s<>"'，。；！？、【】（）]+/i);
  if (!match) throw new VideoError("未找到有效的视频链接");
  const url = match[0].replace(/[),.!;]+$/, "");
  return allowedUrl(url).href;
}

export class VideoError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function allowedUrl(value, env, base) {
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

export function mediaExtension(url) {
  return url.pathname.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() || "";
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

export async function readBytes(response, max, onChunk) {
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
      onChunk?.(value.length);
    }
  } finally { try { await reader.cancel(); } catch {} }
  if (parts.length === 1) return parts[0];
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part,offset); offset += part.length; }
  return bytes;
}


// Bounded parallel work with ordered results; abort sibling requests on failure.
// A dynamic limit can call pump when extra capacity becomes available mid-request.
export async function mapConcurrent(items, limit, signal, task) {
  if (signal?.aborted) throw signal.reason;
  const controller = new AbortController();
  const results = new Array(items.length);
  let next = 0, active = 0, done = false;
  return new Promise((resolve,reject)=>{
    const cleanup = () => signal?.removeEventListener("abort",abort);
    const finish = () => {done=true;cleanup();resolve(results);};
    const fail = error => {
      if(done)return;
      done=true;
      controller.abort(error);
      cleanup();
      reject(error);
    };
    const abort = () => fail(signal.reason);
    function pump() {
      if(done)return;
      const cap=Math.max(1,Math.floor(typeof limit==="function"?limit(pump):limit));
      while(!done && next<items.length && active<cap){
        const index=next++;
        active++;
        let pending;
        try {pending=task(items[index],index,controller.signal);}
        catch(error){fail(error);return;}
        Promise.resolve(pending).then(value=>{
          if(done)return;
          results[index]=value;
          active--;
          pump();
        },fail);
      }
      if(!done && next===items.length && active===0)finish();
    }
    signal?.addEventListener("abort",abort,{once:true});
    pump();
  });
}

export function transientHttp(status) {
  return [408,425,429,500,502,503,504].includes(status);
}

export function responseRetryDelay(response,now=Date.now()){
  const value=response.headers.get("retry-after")?.trim();
  if(value && /^\d+$/.test(value))return Math.min(30001,Number(value)*1000);
  if(value){const date=Date.parse(value);if(Number.isFinite(date))return Math.min(30001,Math.max(0,date-now));}
  return response.status===429 ? 1000 : 300;
}

// Retry only transient network / server failures, with a short abortable backoff.
export async function retryTransient(task, signal, shouldRetry = error =>
  error?.retryable === true || error?.name === "TimeoutError" || error instanceof TypeError) {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw signal.reason;
    try { return await task(); }
    catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (attempt >= 1 || !shouldRetry(error)) throw error;
      const delay = Number.isFinite(error?.retryAfterMs) ? Math.max(0,error.retryAfterMs) : 300;
      // Do not hammer the server or ignore lengthy explicit Retry-After values.
      if (delay>30000) throw error;
      await new Promise((resolve,reject) => {
        const cleanup = () => signal?.removeEventListener("abort",abort);
        const timer = setTimeout(() => {cleanup();resolve();},delay);
        const abort = () => {clearTimeout(timer);cleanup();reject(signal.reason);};
        signal?.addEventListener("abort",abort,{once:true});
      });
    }
  }
}

export function validTs(bytes) {
  if (bytes.length < 188 || bytes.length % 188 !== 0 ||
      [0,188,376].some(i => i < bytes.length && bytes[i] !== 0x47)) {
    throw new VideoError("来源返回的分片不是有效 MPEG-TS",415);
  }
  return bytes;
}
