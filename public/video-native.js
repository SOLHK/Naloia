import { allowedUrl, parseHlsPlaylist, readBytes, VideoError, mapConcurrent, retryTransient, transientHttp, responseRetryDelay, validTs } from "./video-helpers.js?v=20261230speed";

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
async function browserFetch(value, signal, fetchImpl, timeout = AbortSignal.timeout(25000)) {
  const url = allowedUrl(value);
  const response = await fetchImpl(url.href, {
    method: "GET", mode: "cors", credentials: "omit", redirect: "follow",
    referrerPolicy: "no-referrer",
    signal: typeof AbortSignal.any === "function"
      ? AbortSignal.any([...(signal ? [signal] : []),timeout]) : signal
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
  let total = 0, completed = 0, pending = 0, directBytes = 0;
  let directActive = 0, relayActive = 0, relaySlots = 0, wake;
  let lastReport = performance.now(), windowStart = lastReport, windowBytes = 0;
  let directRate = 0, relayRate = 0, rate;

  // A slow link can leave all eight requests busy for tens of seconds.
  // Test the relay with the NEXT queued segment, never a duplicate download.
  const limit = pump => {
    wake = pump;
    return Math.max(concurrency, Math.min(BROWSER_CONCURRENCY + 1, directActive + relaySlots));
  };
  let sampledAt = lastReport, sampledBytes = 0;
  const probe = fallback && typeof AbortSignal.any === "function" && concurrency === BROWSER_CONCURRENCY && plan.segments.length > concurrency
    ? setInterval(() => {
      const now = performance.now();
      const throughput = (directBytes - sampledBytes) * 1000 / (now - sampledAt);
      sampledAt = now;
      sampledBytes = directBytes;
      if (throughput >= 1024 * 1024) return;
      clearInterval(probe);
      if (concurrency < BROWSER_CONCURRENCY || relayActive || blockedOrigins.size) return;
      directRate = throughput / Math.max(1,directActive);
      relaySlots = 1;
      wake();
    }, 3000) : null;

  function report(force = false, fromRelay = false) {
    const now = performance.now();
    if (!force && now - lastReport < 400) return;
    const bytes = total + pending;
    if (now - windowStart >= 2000) {
      rate = Math.max(0,bytes - windowBytes) * 1000 / (now - windowStart);
      windowStart = now;
      windowBytes = bytes;
    }
    lastReport = now;
    const route = (fromRelay || relayActive) ? (directActive ? "直连 + 中转" : "服务器中转") : "浏览器直连";
    progress(completed,plan.segments.length,bytes,route,rate);
  }
  const throttle=error=>{
    if(error?.upstreamStatus===429 || error?.status===429) {
      clearInterval(probe);
      relaySlots = 0;
      concurrency = Math.min(concurrency,3);
    }
  };
  // Remember CORS/network failures only for this download and for a short time.
  // This avoids making the same failing browser request for every single segment.
  async function routedFetch(value,activeSignal,timeout){
    const origin=allowedUrl(value).origin;
    if(fallback && (blockedOrigins.get(origin)||0)>Date.now())throw new VideoError("该来源暂无法浏览器直连",502);
    try {
      const fetched=await browserFetch(value,activeSignal,fetchImpl,timeout);
      blockedOrigins.delete(origin);
      return fetched;
    } catch(error){
      if(fallback && !activeSignal.aborted && error instanceof TypeError)blockedOrigins.set(origin,Date.now()+15000);
      throttle(error);
      throw error;
    }
  }
  async function direct(segment,activeSignal) {
    directActive++;
    // A shared promise avoids downloading the same key for every segment in parallel.
    const shouldRetry = error => error?.retryable === true || error?.name === "TimeoutError" || (!fallback && error instanceof TypeError);
    return retryTransient(async () => {
      let key;
      if (segment.key) {
        const keyUrl = segment.key.url;
        if (!keys.has(keyUrl)) {
          const request = (async () => {
            const {response} = await routedFetch(keyUrl,activeSignal);
            const raw = await readBytes(response,16);
            if (raw.length !== 16) throw new VideoError("来源未返回有效 AES-128 密钥",502);
            return crypto.subtle.importKey("raw",raw,"AES-CBC",false,["decrypt"]);
          })();
          keys.set(keyUrl,request);
          request.catch(() => {if(keys.get(keyUrl)===request) keys.delete(keyUrl);});
        }
        key = await keys.get(keyUrl);
      }
      // Only time out a stalled transfer. A large segment can make steady
      // progress for longer than the old 25-second total request deadline.
      const idle = new AbortController();
      const expire = () => idle.abort(new DOMException("分片传输超时","TimeoutError"));
      let timer = setTimeout(expire,25000), received = 0, result;
      try {
        const {response} = await routedFetch(segment.url,activeSignal,idle.signal);
        result = await readBytes(response,MAX_SEGMENT,length => {
          clearTimeout(timer);
          timer = setTimeout(expire,25000);
          received += length;
          pending += length;
          directBytes += length;
          report();
        });
      } finally {
        clearTimeout(timer);
        pending -= received;
      }
      if (key) {
        try { result = new Uint8Array(await crypto.subtle.decrypt({name:"AES-CBC",iv:segment.key.iv},key,result)); }
        catch { throw new VideoError("HLS 分片解密失败或链接已过期",502); }
      }
      return validTs(result);
    },activeSignal,shouldRetry).finally(() => { directActive--; });
  }

  async function relay(segment,activeSignal,optional) {
    relayActive++;
    const started = performance.now();
    try {
      const data = validTs(await fallback(segment,activeSignal));
      if (optional && relaySlots) {
        const speed = data.length * 1000 / Math.max(1,performance.now() - started);
        relayRate = relayRate ? (relayRate + speed) / 2 : speed;
        relaySlots = relayRate > directRate * 1.25 ? 4 : 0;
      }
      return data;
    } catch (error) {
      throttle(error);
      relaySlots = 0;
      throw error;
    } finally {
      relayActive--;
    }
  }

  const parts = await mapConcurrent(plan.segments,limit,signal,async (segment,index,activeSignal) => {
    let bytes;
    const useRelay = relayActive < relaySlots;
    if (useRelay) {
      try {
        bytes = await relay(segment,AbortSignal.any([activeSignal,AbortSignal.timeout(8000)]),true);
      } catch (error) {
        if (activeSignal.aborted || [401,413,429].includes(error.status) || error.upstreamStatus===429) throw error;
        // A failed speed probe must not discard the other completed segments.
      }
    }
    let fromRelay = Boolean(bytes);
    if (!bytes) {
      const started = performance.now();
      try {
        bytes = await direct(segment,activeSignal);
        const speed = bytes.length * 1000 / Math.max(1,performance.now() - started);
        directRate = directRate ? (directRate + speed) / 2 : speed;
      } catch (error) {
        if (useRelay || !fallback || activeSignal.aborted || error.status === 413 || error.upstreamStatus===429) throw error;
        clearInterval(probe);
        bytes = await retryTransient(()=>relay(segment,activeSignal,false),activeSignal);
        fromRelay = true;
      }
    }
    if (activeSignal.aborted) throw activeSignal.reason;
    if (bytes.length > MAX_SEGMENT) throw new VideoError("分片大小超过限制",413);
    total += bytes.length;
    if (total > MAX_BROWSER_BYTES) throw new VideoError("视频超过网页合并的 256 MB 限制",413);
    completed++;
    report(true,fromRelay);
    return bytes;
  }).finally(() => clearInterval(probe));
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
