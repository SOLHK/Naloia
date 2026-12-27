import { allowedUrl, parseHlsPlaylist, readBytes, VideoError, mapConcurrent, retryTransient, transientHttp, responseRetryDelay, validTs } from "./video-helpers.js?v=20261227fast";

const MAX_MANIFEST = 2 * 1024 * 1024;
const MAX_SEGMENT = 16 * 1024 * 1024;
export const MAX_BROWSER_BYTES = 256 * 1024 * 1024;
export const BROWSER_CONCURRENCY = 8;
export const WORKER_BATCH_CONCURRENCY = 3;

// Respect constrained mobile networks when the browser exposes connection hints.
export function downloadConcurrency(max,connection=globalThis.navigator?.connection){
  if(connection?.saveData || /^(?:slow-)?2g$/.test(connection?.effectiveType || ""))return Math.max(1,Math.floor(max/3));
  if(connection?.effectiveType==="3g")return Math.max(1,Math.ceil(max/2));
  return max;
}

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
    error.upstreamStatus=response.status;
    error.retryAfterMs=responseRetryDelay(response);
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
  const blockedOrigins = new Map();
  let concurrency=downloadConcurrency(BROWSER_CONCURRENCY);
  let total = 0, completed = 0;
  const throttle=error=>{
    if(error?.upstreamStatus===429) concurrency=Math.max(1,Math.min(concurrency,3));
  };
  // Remember CORS/network failures only for this download and for a short time.
  // This avoids making the same failing browser request for every single segment.
  async function routedFetch(value,activeSignal){
    const origin=allowedUrl(value).origin;
    if(fallback && (blockedOrigins.get(origin)||0)>Date.now())throw new VideoError("该来源暂无法浏览器直连",502);
    try {
      const fetched=await browserFetch(value,activeSignal,fetchImpl);
      blockedOrigins.delete(origin);
      return fetched;
    } catch(error){
      if(fallback && !activeSignal.aborted && error instanceof TypeError)blockedOrigins.set(origin,Date.now()+15000);
      throttle(error);
      throw error;
    }
  }
  const parts = await mapConcurrent(plan.segments,()=>concurrency,signal,async (segment,index,activeSignal) => {
    // A shared promise avoids downloading the same key for every segment in parallel.
    const shouldRetry = error => error?.retryable === true || error?.name === "TimeoutError" || (!fallback && error instanceof TypeError);
    let bytes;
    try {
      bytes = await retryTransient(async () => {
        let key;
        if (segment.key) {
          const keyUrl = segment.key.url;
          if (!keys.has(keyUrl)) {
            const pending = (async () => {
              const {response} = await routedFetch(keyUrl,activeSignal);
              const raw = await readBytes(response,16);
              if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥",502);
              return crypto.subtle.importKey("raw",raw,"AES-CBC",false,["decrypt"]);
            })();
            keys.set(keyUrl,pending);
            pending.catch(() => {if(keys.get(keyUrl)===pending) keys.delete(keyUrl);});
          }
          key = await keys.get(keyUrl);
        }
        const {response} = await routedFetch(segment.url,activeSignal);
        let result = await readBytes(response,MAX_SEGMENT);
        if (key) {
          try { result = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:segment.key.iv},key,result)); }
          catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
        }
        return validTs(result);
      },activeSignal,shouldRetry);
    } catch (error) {
      if (!fallback || activeSignal.aborted || error.status === 413 || error.upstreamStatus===429) throw error;
      bytes = validTs(await retryTransient(async()=>{
        try{return await fallback(segment,activeSignal);}
        catch(error){throttle(error);throw error;}
      },activeSignal));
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
  let concurrency=downloadConcurrency(WORKER_BATCH_CONCURRENCY);
  const batches = await mapConcurrent(starts,()=>concurrency,signal,async(start,index,activeSignal)=>{
    const count = Math.min(batchSize,segmentCount-start);
    let attempts=0;
    const result = await retryTransient(async()=>{
      let response;
      try {response=await fetchChunk(start,activeSignal,attempts++);}
      catch(error){if(error?.upstreamStatus===429 || error?.status===429)concurrency=1;throw error;}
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
        if (!size || size % 188 !== 0) {
          const error=new VideoError("服务器返回的视频分片不完整",502);
          error.retryable=true;
          throw error;
        }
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
