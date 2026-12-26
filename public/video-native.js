import { allowedUrl, parseHlsPlaylist, readBytes, VideoError, mapConcurrent, retryTransient, transientHttp, validTs } from "./video-helpers.js?v=20261226speed";

const MAX_MANIFEST = 2 * 1024 * 1024;
const MAX_SEGMENT = 16 * 1024 * 1024;
export const MAX_BROWSER_BYTES = 256 * 1024 * 1024;
export const BROWSER_CONCURRENCY = 6;
export const WORKER_BATCH_CONCURRENCY = 2;

// Only ordinary CORS-enabled requests, without cookies, credentials or modified origin.
async function browserFetch(value, signal, fetchImpl) {
  const url = allowedUrl(value);
  const response = await fetchImpl(url.href, {
    method: "GET", mode: "cors", credentials: "omit", redirect: "follow",
    referrerPolicy: "no-referrer",
    signal: typeof AbortSignal.any === "function"
      ? AbortSignal.any([...(signal ? [signal] : []),AbortSignal.timeout(25000)]) : signal
  });
  if (response.url) allowedUrl(response.url);
  if (!response.ok || response.status !== 200) {
    try { await response.body?.cancel(); } catch {}
    const error = new VideoError(`浏览器读取失败：HTTP ${response.status}`,502);
    error.retryable = transientHttp(response.status);
    throw error;
  }
  return { response, url: response.url || url.href };
}

export async function resolveBrowserHls(value, signal, fetchImpl = fetch) {
  let next = value;
  for (let depth = 0; depth < 3; depth++) {
    const { url, data } = await retryTransient(async () => {
      const {response,url} = await browserFetch(next,signal,fetchImpl);
      return {url,data:await readBytes(response,MAX_MANIFEST)};
    },signal,error=>error?.retryable === true || error?.name === "TimeoutError");
    const plan = await parseHlsPlaylist(new TextDecoder().decode(data), url);
    if (!plan.variant) return plan;
    next = plan.variant;
  }
  throw new VideoError("HLS 清单嵌套次数过多", 415);
}

export async function downloadBrowserHls(plan, signal, progress = () => {}, fetchImpl = fetch, fallback = null) {
  const keys = new Map();
  let total = 0, completed = 0;
  const parts = await mapConcurrent(plan.segments,BROWSER_CONCURRENCY,signal,async (segment,index,activeSignal) => {
    // A shared promise avoids downloading the same key six times in parallel.
    const shouldRetry = error => error?.retryable === true || error?.name === "TimeoutError" || (!fallback && error instanceof TypeError);
    let bytes;
    try {
      bytes = await retryTransient(async () => {
        let key;
        if (segment.key) {
          const keyUrl = segment.key.url;
          if (!keys.has(keyUrl)) {
            const pending = (async () => {
              const {response} = await browserFetch(keyUrl,activeSignal,fetchImpl);
              const raw = await readBytes(response,16);
              if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥",502);
              return crypto.subtle.importKey("raw",raw,"AES-CBC",false,["decrypt"]);
            })();
            keys.set(keyUrl,pending);
            pending.catch(() => {if(keys.get(keyUrl)===pending) keys.delete(keyUrl);});
          }
          key = await keys.get(keyUrl);
        }
        const {response} = await browserFetch(segment.url,activeSignal,fetchImpl);
        let result = await readBytes(response,MAX_SEGMENT);
        if (key) {
          try { result = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:segment.key.iv},key,result)); }
          catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
        }
        return validTs(result);
      },activeSignal,shouldRetry);
    } catch (error) {
      if (!fallback || activeSignal.aborted || error.status === 413) throw error;
      bytes = validTs(await retryTransient(()=>fallback(segment,activeSignal),activeSignal));
    }
    if (activeSignal.aborted) throw activeSignal.reason;
    if (bytes.length > MAX_SEGMENT) throw new VideoError("分片大小超过限制",413);
    total += bytes.length;
    if (total > MAX_BROWSER_BYTES) throw new VideoError("视频超过网页合并的 256 MB 限制",413);
    progress(++completed,plan.segments.length,total);
    return bytes;
  });
  return {blob:new Blob(parts,{type:"video/mp2t"}),bytes:total,segmentCount:plan.segments.length};
}

// Fetch independent server batches in parallel, but retain playlist order in the final Blob.
// Account for bytes as they arrive; failed attempts discard their own partial data before retry.
export async function downloadWorkerBatches(plan, signal, progress, fetchChunk) {
  const {segmentCount,batchSize} = plan;
  if (!Number.isInteger(batchSize) || batchSize <= 0 || batchSize > 6 ||
      !Number.isInteger(segmentCount) || segmentCount <= 0 || segmentCount > 5000) throw new Error("清单格式错误");
  const starts = Array.from({length:Math.ceil(segmentCount/batchSize)},(_,i)=>i*batchSize);
  let reserved = 0, bytes = 0, completed = 0;
  const batches = await mapConcurrent(starts,WORKER_BATCH_CONCURRENCY,signal,async(start,index,activeSignal)=>{
    const count = Math.min(batchSize,segmentCount-start);
    const result = await retryTransient(async()=>{
      const response = await fetchChunk(start,activeSignal);
      const reader = response.body?.getReader();
      if (!reader) throw new VideoError("服务器未返回视频数据",502);
      const parts = [];
      let size = 0, success = false;
      try {
        while (true) {
          if (activeSignal.aborted) throw activeSignal.reason;
          const {done,value} = await reader.read();
          if (done) break;
          size += value.byteLength;
          reserved += value.byteLength;
          if (reserved > MAX_BROWSER_BYTES) throw new VideoError("视频超过网页合并的 256 MB 限制",413);
          if (size > count*MAX_SEGMENT) throw new VideoError("分片大小超过限制",413);
          parts.push(value);
        }
        if (!size || size % 188 !== 0) throw new VideoError("服务器返回的视频分片不完整",502);
        success = true;
        return {parts,size};
      } finally {
        if (!success) reserved -= size;
        try { await reader.cancel(); } catch {}
      }
    },activeSignal);
    if (activeSignal.aborted) throw activeSignal.reason;
    bytes += result.size;
    completed += count;
    progress(completed,segmentCount,bytes);
    return result.parts;
  });
  return {blob:new Blob(batches.flat(),{type:"video/mp2t"}),bytes,segmentCount};
}
