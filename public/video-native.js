import { allowedUrl, parseHlsPlaylist, readBytes, VideoError } from "./video-helpers.js";

const MAX_MANIFEST = 2 * 1024 * 1024;
const MAX_SEGMENT = 16 * 1024 * 1024;
export const MAX_BROWSER_BYTES = 256 * 1024 * 1024;

// Only ordinary CORS-enabled requests, without cookies, credentials or modified origin.
async function browserFetch(value, signal, fetchImpl) {
  const url = allowedUrl(value);
  const response = await fetchImpl(url.href, {
    method: "GET", mode: "cors", credentials: "omit", redirect: "follow",
    referrerPolicy: "no-referrer", signal: typeof AbortSignal.any === "function" && signal ? AbortSignal.any([signal,AbortSignal.timeout(25000)]) : signal
  });
  if (response.url) allowedUrl(response.url);
  if (!response.ok || response.status !== 200) {
    try { await response.body?.cancel(); } catch {}
    throw new VideoError(`浏览器读取失败：HTTP ${response.status}`, 502);
  }
  return { response, url: response.url || url.href };
}

export async function resolveBrowserHls(value, signal, fetchImpl = fetch) {
  let next = value;
  for (let depth = 0; depth < 3; depth++) {
    const { response, url } = await browserFetch(next, signal, fetchImpl);
    const data = await readBytes(response, MAX_MANIFEST);
    const plan = await parseHlsPlaylist(new TextDecoder().decode(data), url);
    if (!plan.variant) return plan;
    next = plan.variant;
  }
  throw new VideoError("HLS 清单嵌套次数过多", 415);
}

export async function downloadBrowserHls(plan, signal, progress = () => {}, fetchImpl = fetch, fallback = null) {
  const keys = new Map();
  const parts = [];
  let total = 0;
  for (let i = 0; i < plan.segments.length; i++) {
    if (signal?.aborted) throw new DOMException("已取消", "AbortError");
    const segment = plan.segments[i];
    let bytes;
    try {
    let key;
    if (segment.key) {
      key = keys.get(segment.key.url);
      if (!key) {
        const {response} = await browserFetch(segment.key.url, signal, fetchImpl);
        const raw = await readBytes(response, 16);
        if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥", 502);
        key = await crypto.subtle.importKey("raw", raw, "AES-CBC", false, ["decrypt"]);
        keys.set(segment.key.url, key);
      }
    }
    const {response} = await browserFetch(segment.url, signal, fetchImpl);
    bytes = await readBytes(response, MAX_SEGMENT);
    if (key) {
      try { bytes = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC", iv:segment.key.iv},key,bytes)); }
      catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
    }
    } catch (error) {
      if (!fallback || signal?.aborted) throw error;
      bytes = await fallback(segment, signal);
    }
    if (bytes.length < 188 || bytes.length % 188 !== 0 ||
        [0,188,376].some(j => j < bytes.length && bytes[j] !== 0x47)) {
      throw new VideoError("来源返回的分片不是有效 MPEG-TS",415);
    }
    total += bytes.length;
    if (total > MAX_BROWSER_BYTES) throw new VideoError("视频超过网页合并的 256 MB 限制",413);
    parts.push(bytes);
    progress(i+1, plan.segments.length, total);
  }
  return {blob: new Blob(parts,{type:"video/mp2t"}), bytes:total, segmentCount:plan.segments.length};
}
