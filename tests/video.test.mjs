import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { extractVideoSources, handleVideoApi } from "../src/video.js";
import { normalizeVideoInput } from "../public/video-helpers.js";
import { resolveBrowserHls, downloadBrowserHls, downloadWorkerBatches, BROWSER_CONCURRENCY, WORKER_BATCH_CONCURRENCY, downloadConcurrency } from "../public/video-native.js";

const env = { ADMIN_PASSWORD: "test-password" };
const origin = "https://naloia.example";
async function login() {
  const res = await worker.fetch(new Request(origin + "/api/admin/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
}

function req(path, url, cookie, extras = {}) {
  return new Request(origin + "/api/admin/video/" + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...(extras.headers || {}) },
    body: JSON.stringify({ url, ...extras.body })
  });
}

test("video endpoints reject unsigned and forged sessions without fetching", async () => {
  for (const path of ["resolve", "download", "hls-chunk", "hls-segment"]) {
    for (const cookie of [undefined, "naloia_admin=9999999999999." + "a".repeat(64)]) {
      const response = await handleVideoApi(req(path, "https://media.example.org/video.mp4", cookie), env, () => {
        assert.fail("unauthenticated network call");
      });
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
    }
    assert.equal((await worker.fetch(req(path, "https://media.example.org/video.mp4"), env)).status, 401);
  }
});

test("extracts explicit video sources across arbitrary public domains and rejects private destinations", () => {
  const sources = extractVideoSources(`
    <video src="/clips/a.mp4?x=1&amp;y=2"><source src="https://cdn.example.org/a.webm">
    <source src="/media/a.m3u8"><source src="https://another-cdn.example.org/no.mp4"><source src="https://127.0.0.1/private.mp4"></video>
    <meta property="og:video" content="https://cdn.example.org/a.webm">
    <script>const fake='<video src="/bad.mp4">';</script>`,
    "https://media.example.org/page", env);
  assert.deepEqual(sources.map(s => [s.url,s.format,s.downloadable]), [
    ["https://media.example.org/clips/a.mp4?x=1&y=2","MP4",true],
    ["https://cdn.example.org/a.webm","WEBM",true],
    ["https://media.example.org/media/a.m3u8","HLS",true],
    ["https://another-cdn.example.org/no.mp4","MP4",true]
  ]);
});

test("blocks private URLs, cross-site requests and private redirect escapes", async () => {
  const cookie = await login();
  const never = () => assert.fail("unexpected external fetch");
  for (const url of ["ftp://media.example.org/a.mp4", "https://127.0.0.1/a.mp4", "https://2130706433/a.mp4", "https://[::1]/a.mp4", "https://media.example.org:8080/a.mp4", "https://user@media.example.org/a.mp4", "http://router.home.arpa/a.mp4", "https://localhost./a.mp4", "http://metadata.google.internal/a.mp4"]) {
    assert.equal((await handleVideoApi(req("resolve",url,cookie),env,never)).status,url.startsWith("ftp:")?400:403);
  }
  assert.equal((await handleVideoApi(req("download","https://media.example.org/a.mp4",cookie,{headers:{origin:"https://other.example"}}),env,never)).status,403);
  let calls = 0;
  const response = await handleVideoApi(req("resolve","https://media.example.org/page",cookie),env,async () => {
    calls++;
    return new Response(null,{status:302,headers:{location:"http://169.254.169.254/a.mp4"}});
  });
  assert.equal(response.status,403);
  assert.equal(calls,1);
});

test("authenticated resolve discovers HTML sources and streams direct videos privately", async () => {
  const cookie = await login();
  const resolve = await handleVideoApi(req("resolve","https://media.example.org/page",cookie),env,async (url,options) => {
    assert.equal(options.redirect,"manual");
    assert.equal(options.headers.cookie,undefined);
    return new Response('<video src="/a.mp4"></video>',{headers:{"content-type":"text/html"}});
  });
  assert.equal(resolve.status,200);
  const {sources} = await resolve.json();
  assert.equal(sources[0].url,"https://media.example.org/a.mp4");
  const download = await handleVideoApi(req("download",sources[0].url,cookie),env,async () => new Response("fake-video-bytes",{
    headers:{"content-type":"video/mp4","set-cookie":"upstream=1"}
  }));
  assert.equal(download.status,200);
  assert.equal(download.headers.get("content-disposition"),'attachment; filename="naloia-video.mp4"');
  assert.equal(download.headers.get("cache-control"),"private, no-store");
  assert.equal(download.headers.get("set-cookie"),null);
  assert.equal(await download.text(),"fake-video-bytes");
  const html = await handleVideoApi(req("download",sources[0].url,cookie),env,async () => new Response("<html>",{headers:{"content-type":"text/html"}}));
  assert.equal(html.status,415);
  const blocked = await handleVideoApi(req("resolve","https://media.example.org/page",cookie),env,async () => new Response("Forbidden",{status:403}));
  assert.equal(blocked.status,502);
  assert.match((await blocked.json()).error,/403/);
});

test("limits HTML size and accepts standard browser download form", async () => {
  const cookie = await login();
  const over = await handleVideoApi(req("resolve","https://media.example.org/page",cookie),env,async () =>
    new Response("x".repeat(2*1024*1024+1),{headers:{"content-type":"text/html"}}));
  assert.equal(over.status,413);
  const form = new Request(origin+"/api/admin/video/download",{method:"POST",headers:{cookie, origin},
    body:new URLSearchParams({url:"https://media.example.org/a.mp4"})});
  const response = await handleVideoApi(form,env,async () => new Response("mock",{headers:{"content-type":"video/mp4"}}));
  assert.equal(response.status,200);
});

test("HLS signed URLs are preserved, standard AES-128 segments merge in order without extra confirmation", async () => {
  const cookie = await login();
  const manifest = "https://op.rfcbyf.cn/video/test.m3u8?auth_key=synthetic-signature";
  const keyUrl = "https://qw.xqysih.cn/key?auth_key=synthetic-key";
  const segment1 = "https://qw.xqysih.cn/one.ts?auth_key=synthetic-segment-1";
  const segment2 = "https://qw.xqysih.cn/two.ts?auth_key=synthetic-segment-2";
  const key = new Uint8Array(16).fill(7);
  const iv = new Uint8Array(16).fill(3);
  const keyObj = await crypto.subtle.importKey("raw",key,"AES-CBC",false,["encrypt"]);
  const rawSegments = [new Uint8Array(188).fill(1),new Uint8Array(188).fill(2)];
  for (const segment of rawSegments) segment[0] = 0x47;
  const encrypted = await Promise.all(rawSegments.map(s => crypto.subtle.encrypt({name:"AES-CBC",iv},keyObj,s)));
  const playlist = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-KEY:METHOD=AES-128,URI="${keyUrl}",IV=0x03030303030303030303030303030303
#EXTINF:5,
${segment1}
#EXTINF:4,
${segment2}
#EXT-X-ENDLIST`;
  const requests = [];
  const mock = async url => {
    requests.push(url);
    if (url === manifest) return new Response(playlist,{headers:{"content-type":"application/vnd.apple.mpegurl"}});
    if (url === keyUrl) return new Response(key);
    if (url === segment1) return new Response(encrypted[0]);
    if (url === segment2) return new Response(encrypted[1]);
    assert.fail("unexpected source");
  };
  const resolve = await handleVideoApi(req("resolve",manifest,cookie),env,mock);
  assert.equal(resolve.status,200);
  const [{fingerprint,segmentCount,duration,downloadable}] = (await resolve.json()).sources;
  assert.deepEqual([segmentCount,duration,downloadable],[2,9,true]);
  assert.deepEqual(requests,[manifest]);
  requests.length=0;
  const chunk = await handleVideoApi(req("hls-chunk",manifest,cookie,{body:{start:0,fingerprint}}),env,mock);
  assert.equal(chunk.status,200);
  assert.equal(chunk.headers.get("content-type"),"video/mp2t");
  assert.deepEqual([...new Uint8Array(await chunk.arrayBuffer())],[...rawSegments[0],...rawSegments[1]]);
  assert.deepEqual(requests,[manifest,keyUrl,segment1,segment2]);
});

test("HLS rejects DRM, live playlists, modified plans and private segment hosts", async () => {
  const cookie = await login();
  const url = "https://media.example.org/test.m3u8";
  const resolve = text => handleVideoApi(req("resolve",url,cookie),env,async()=>new Response(text));
  assert.equal((await resolve("#EXTM3U\n#EXTINF:5,\na.ts")).status,415);
  assert.equal((await resolve('#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST')).status,415);
  assert.equal((await resolve("#EXTM3U\n#EXTINF:5,\nhttps://192.168.1.1/a.ts\n#EXT-X-ENDLIST")).status,403);
  const chunk = await handleVideoApi(req("hls-chunk",url,cookie,{body:{start:0,fingerprint:"wrong"}}),env,async()=>new Response("#EXTM3U\n#EXTINF:5,\na.ts\n#EXT-X-ENDLIST"));
  assert.equal(chunk.status,409);
});

test("HLS splits long VOD into independent batches without external key requests for clear segments", async () => {
  const cookie = await login();
  const url = "https://media.example.org/test.m3u8";
  const playlist = "#EXTM3U\n"+Array.from({length:49},(_,i)=>`#EXTINF:5,\n${i}.ts`).join("\n")+"\n#EXT-X-ENDLIST";
  const segment = new Uint8Array(188); segment[0]=0x47;
  let calls=0;
  const mock=async u=>{calls++;return new Response(u===url?playlist:segment);};
  const r=await handleVideoApi(req("resolve",url,cookie),env,mock);
  const [plan]=(await r.json()).sources;
  assert.equal(plan.segmentCount,49);
  for(let start=0;start<49;start+=plan.batchSize){
    calls=0;
    const res=await handleVideoApi(req("hls-chunk",url,cookie,{body:{start,fingerprint:plan.fingerprint}}),env,mock);
    assert.equal(res.status,200);
    assert.equal((await res.arrayBuffer()).byteLength,Math.min(6,49-start)*188);
    assert.ok(calls<=7);
  }
});

test("unknown public domains, plain HTTP, cross-domain redirects and binary video downloads work without host configuration", async () => {
  const cookie = await login();
  const calls = [];
  const initial = "http://new-video-provider.example.org/video";
  const target = "https://other-media-cdn.example.net/movie.mkv?signature=example";
  const mockFetch = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, "manual");
    assert.equal(options.headers.cookie, undefined);
    if (url === initial) return new Response(null, {status:302, headers:{location:target}});
    assert.equal(url,target);
    return new Response("synthetic-video", {headers:{"content-type":"application/octet-stream"}});
  };
  const r = await handleVideoApi(req("resolve",initial,cookie),env,mockFetch);
  assert.equal(r.status,200);
  assert.deepEqual((await r.json()).sources,[{url:target,format:"MKV",downloadable:true}]);
  assert.deepEqual(calls,[initial,target]);
  const downloaded = await handleVideoApi(req("download",target,cookie),env,mockFetch);
  assert.equal(downloaded.status,200);
  assert.equal(downloaded.headers.get("content-type"),"video/x-matroska");
  assert.equal(downloaded.headers.get("content-disposition"),'attachment; filename="naloia-video.mkv"');
});

test("HLS accepts manifest, key and TS segments across different new public domains", async () => {
  const cookie = await login();
  const initial = "https://brand-new-playlists.example.net/video.m3u8";
  const segment = "https://brand-new-segments.example.com/1.ts";
  const r = await handleVideoApi(req("resolve",initial,cookie),env,async () => new Response(
    `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI="https://brand-new-keys.example.org/key"\n#EXTINF:5,\n${segment}\n#EXT-X-ENDLIST`));
  assert.equal(r.status,200);
  assert.equal((await r.json()).sources[0].segmentCount,1);
});

test("extracts URL from share text and preserves complete signed query", async () => {
  const url = "https://v.douyin.com/example/";
  assert.equal(normalizeVideoInput("8.94 复制打开抖音，看看作品 " + url + " abc:/ :7pm"),url);
  const signed = "https://media.example.org/a.m3u8?auth_key=abc-def&v=3&time=0&project_id=test&pv=1";
  assert.equal(normalizeVideoInput(signed),signed);
  const cookie = await login();
  const actual = await handleVideoApi(req("resolve","分享文案 "+url+" 复制打开",cookie),env,async (source)=>{
    assert.equal(source,url);
    return new Response("<html></html>",{headers:{"content-type":"text/html"}});
  });
  assert.equal(actual.status,200);
  assert.equal((await actual.json()).pageUrl,url);
});

test("public JSON-LD video metadata is extracted without running page scripts", () => {
  const page = '<script type="application/ld+json">'+JSON.stringify({"@context":"https://schema.org","@graph":[
    {"@type":"VideoObject","contentUrl":"https://new.example.org/play?id=1","encodingFormat":"video/mp4"},
    {"@type":"VideoObject","contentUrl":"http://127.0.0.1/private.mp4"}
  ]})+'</script><script>const a="https://evil.example.org/fake.mp4"</script>';
  assert.deepEqual(extractVideoSources(page,"https://base.example.org/page",env),[
    {url:"https://new.example.org/play?id=1",format:"MP4",downloadable:true}
  ]);
});

test("browser-first HLS fetch uses ordinary CORS, preserves signature and merges synthetic AES-128 data", async () => {
  const manifest = "https://media.example.org/a.m3u8?auth=abc";
  const segment = "https://cdn.example.org/a.ts?auth=def";
  const keyUrl = "https://keys.example.org/key?auth=ghi";
  const key = new Uint8Array(16).fill(8);
  const raw = new Uint8Array(188); raw[0]=0x47;
  const iv = new Uint8Array(16);
  const encrypted = await crypto.subtle.encrypt({name:"AES-CBC",iv},await crypto.subtle.importKey("raw",key,"AES-CBC",false,["encrypt"]),raw);
  const playlist = `#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="${keyUrl}",IV=0x0\n#EXTINF:5,\n${segment}\n#EXT-X-ENDLIST`;
  const seen = [];
  const mock = async (url,options) => {
    seen.push(url);
    assert.equal(options.mode,"cors");assert.equal(options.credentials,"omit");
    if (url===manifest) return new Response(playlist);
    if (url===keyUrl) return new Response(key);
    if (url===segment) return new Response(encrypted);
    assert.fail("unexpected URL");
  };
  const signal=new AbortController().signal;
  const plan=await resolveBrowserHls(manifest,signal,mock);
  const result=await downloadBrowserHls(plan,signal,()=>{},mock);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),raw);
  assert.deepEqual(seen,[manifest,keyUrl,segment]);
});

test("hybrid browser HLS retries a CORS-blocked segment via authenticated server without reloading manifest", async () => {
  const manifest="https://media.example.org/a.m3u8";
  const segment="https://cdn.example.org/a.ts";
  const raw=new Uint8Array(188);raw[0]=0x47;
  const signal=new AbortController().signal;
  const plan=await resolveBrowserHls(manifest,signal,async()=>new Response(`#EXTM3U\n#EXTINF:5,\n${segment}\n#EXT-X-ENDLIST`));
  const cookie=await login();
  const result=await downloadBrowserHls(plan,signal,()=>{},async()=>{throw new TypeError("CORS");},async item=>{
    const response=await handleVideoApi(req("hls-segment",item.url,cookie,{body:{key:null}}),env,async source=>{
      assert.equal(source,segment);
      return new Response(raw);
    });
    assert.equal(response.status,200);
    return new Uint8Array(await response.arrayBuffer());
  });
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),raw);
  const denied=await handleVideoApi(req("hls-segment","http://127.0.0.1/a.ts",cookie),env,()=>assert.fail());
  assert.equal(denied.status,403);
});

test("Douyin public router-data resolves the exact target work, excluding unrelated audio and recommendations", () => {
  const id="7721959413548398827";
  const intended="https://video.example.org/playwm?id=target&signature=original";
  const another="https://video.example.org/play?id=recommendation";
  const state={loaderData:{ "video_(id)/page":{videoInfoRes:{item_list:[
    {aweme_id:"9999999999999999999",video:{play_addr:{url_list:[another]}}},
    {aweme_id:id,video:{play_addr:{url_list:[intended]},cover:{url_list:["https://img.example.org/cover.jpg"]}},
      music:{play_url:{url_list:["https://audio.example.org/music.mp3"]}}}
  ]}}}};
  const html=`<script>window._ROUTER_DATA = ${JSON.stringify(state)}; console.log("not executed");</script>`;
  assert.deepEqual(extractVideoSources(html,`https://www.iesdouyin.com/share/video/${id}/`,env),[
    {url:intended,format:"MP4",downloadable:true}
  ]);
  assert.deepEqual(extractVideoSources(html,"https://www.iesdouyin.com/share/video/1111111111111111111/",env),[]);
});

test("Douyin encoded hydration state, short-link redirect and unchanged media address", async () => {
  const id="7721959413548398827";
  const page=`https://www.douyin.com/video/${id}`;
  const source="https://cdn.example.org/video.mp4?signature=original";
  const state={itemInfo:{itemStruct:{id,video:{playAddr:[{src:source}]}}}};
  const html=`<script id="RENDER_DATA" type="application/json">${encodeURIComponent(JSON.stringify(state))}</script>`;
  const cookie=await login();
  const short="https://v.douyin.com/synthetic/";
  let calls=0;
  const response=await handleVideoApi(req("resolve","复制打开抖音 "+short+" 分享",cookie),env,async url=>{
    calls++;
    if(url===short)return new Response(null,{status:302,headers:{location:page}});
    assert.equal(url,page);
    return new Response(html,{headers:{"content-type":"text/html"}});
  });
  assert.equal(response.status,200);
  assert.equal(calls,2);
  assert.deepEqual((await response.json()).sources,[{url:source,format:"MP4",downloadable:true}]);
});

test("video build endpoint requires developer session and exposes synchronized build marker", async () => {
  const path=origin+"/api/admin/video/version";
  assert.equal((await worker.fetch(new Request(path),env)).status,401);
  const cookie=await login();
  const response=await worker.fetch(new Request(path,{headers:{cookie}}),env);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{isAdmin:true,version:"20261230.2"});
  assert.equal(response.headers.get("cache-control"),"private, no-store");
});

test("Douyin retries alternate public desktop/share representation of same work", async () => {
  const id="7721959413548398827";
  const mobile=`https://www.iesdouyin.com/share/video/${id}/`;
  const desktop=`https://www.douyin.com/video/${id}`;
  const url="https://cdn.example.org/playwm?auth=unchanged";
  const html=`<script>window._ROUTER_DATA = ${JSON.stringify({item_list:[{aweme_id:id,video:{play_addr:{url_list:[url]}}}]})};</script>`;
  const cookie=await login();
  const seen=[];
  const response=await handleVideoApi(req("resolve",mobile,cookie),env,async source=>{
    seen.push(source);
    assert.ok([mobile,desktop].includes(source));
    return new Response(source===mobile?"<html></html>":html,{headers:{"content-type":"text/html"}});
  });
  assert.equal(response.status,200);
  assert.deepEqual(seen,[mobile,desktop]);
  assert.deepEqual((await response.json()).sources,[{url,format:"MP4",downloadable:true}]);
});

const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const tsPacket = i => {const bytes=new Uint8Array(188).fill(i);bytes[0]=0x47;return bytes;};
const syntheticPlan = n => ({segments:Array.from({length:n},(_,i)=>({url:`https://media.example.org/${i}.ts`,key:null}))});

test("browser HLS uses eight concurrent downloads and emits original playlist order",async()=>{
  const n=15, plan=syntheticPlan(n);
  let active=0, peak=0;
  const progress=[];
  const result=await downloadBrowserHls(plan,new AbortController().signal,(count,total,bytes)=>progress.push([count,total,bytes]),
    async url=>{
      const i=Number(new URL(url).pathname.match(/\d+/)[0]);
      peak=Math.max(peak,++active);
      await pause((6-i%6)*5);
      active--;
      return new Response(tsPacket(i));
    });
  assert.equal(peak,BROWSER_CONCURRENCY);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),new Uint8Array(Array.from({length:n},(_,i)=>[...tsPacket(i)]).flat()));
  assert.deepEqual(progress.at(-1),[n,n,n*188]);
  assert.deepEqual(progress.map(p=>p[0]),Array.from({length:n},(_,i)=>i+1));
});

test("browser parallel AES-128 shares key request and retries transient segment failures once",async()=>{
  const plan=syntheticPlan(8), keyUrl="https://key.example.org/a";
  const rawKey=new Uint8Array(16).fill(2), iv=new Uint8Array(16);
  const key=await crypto.subtle.importKey("raw",rawKey,"AES-CBC",false,["encrypt"]);
  const encrypted=await Promise.all(plan.segments.map((s,i)=>crypto.subtle.encrypt({name:"AES-CBC",iv},key,tsPacket(i))));
  plan.segments.forEach(s=>s.key={url:keyUrl,iv});
  let keyCalls=0, failingCalls=0;
  const result=await downloadBrowserHls(plan,undefined,()=>{},async url=>{
    if(url===keyUrl){keyCalls++;await pause(15);return new Response(rawKey);}
    const i=Number(new URL(url).pathname.match(/\d+/)[0]);
    if(i===1 && ++failingCalls===1)return new Response(null,{status:503});
    return new Response(encrypted[i]);
  });
  assert.equal(keyCalls,1);
  assert.equal(failingCalls,2);
  assert.equal(result.bytes,8*188);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),new Uint8Array(Array.from({length:8},(_,i)=>[...tsPacket(i)]).flat()));
});

test("cancelling parallel browser HLS stops queued downloads and aborts in-flight fetches",async()=>{
  const controller=new AbortController();
  let calls=0, aborted=0;
  const progress=[];
  const promise=downloadBrowserHls(syntheticPlan(30),controller.signal,(...args)=>progress.push(args),async(url,{signal})=>{
    calls++;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>resolve(new Response(tsPacket(1))),100);
      signal.addEventListener("abort",()=>{clearTimeout(timer);aborted++;reject(signal.reason);},{once:true});
    });
  });
  controller.abort();
  await assert.rejects(promise,{name:"AbortError"});
  assert.equal(calls,BROWSER_CONCURRENCY);assert.equal(aborted,BROWSER_CONCURRENCY);assert.equal(progress.length,0);
});

test("server HLS batch fetches up to 3 origin segments in parallel and streams them in order",async()=>{
  const cookie=await login(), url="https://media.example.org/test.m3u8";
  const manifest="#EXTM3U\n"+Array.from({length:6},(_,i)=>`#EXTINF:1,\n${i}.ts`).join("\n")+"\n#EXT-X-ENDLIST";
  let active=0, peak=0, calls=0;
  const mock=async source=>{
    if(source===url)return new Response(manifest);
    const i=Number(new URL(source).pathname.match(/\d+/)[0]);
    calls++;peak=Math.max(peak,++active);
    await pause((3-i%3)*8);active--;
    return new Response(tsPacket(i));
  };
  const [{fingerprint}]=(await (await handleVideoApi(req("resolve",url,cookie),env,mock)).json()).sources;
  const batch=await handleVideoApi(req("hls-chunk",url,cookie,{body:{start:0,fingerprint}}),env,mock);
  assert.equal(batch.status,200);
  assert.deepEqual(new Uint8Array(await batch.arrayBuffer()),new Uint8Array(Array.from({length:6},(_,i)=>[...tsPacket(i)]).flat()));
  assert.equal(peak,3);assert.equal(calls,6);
});

test("browser worker-batch mode downloads three batches concurrently, retries failed partial stream, preserves order",async()=>{
  const plan={segmentCount:13,batchSize:6};
  let active=0,peak=0,attempts=0;
  const result=await downloadWorkerBatches(plan,undefined,()=>{},async start=>{
    peak=Math.max(peak,++active);
    await pause(start===0?30:5);active--;
    if(start===0 && ++attempts===1){
      let first=true;
      return new Response(new ReadableStream({pull(controller){
        if(first){controller.enqueue(tsPacket(0));first=false;}
        else controller.error(new TypeError("network disconnected"));
      }}));
    }
    const data=new Uint8Array(Array.from({length:Math.min(6,13-start)},(_,i)=>[...tsPacket(start+i)]).flat());
    return new Response(data);
  });
  assert.equal(peak,WORKER_BATCH_CONCURRENCY);assert.equal(attempts,2);assert.equal(result.bytes,13*188);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),new Uint8Array(Array.from({length:13},(_,i)=>[...tsPacket(i)]).flat()));
});

test("permanent browser origin error goes directly to authenticated fallback without repeating",async()=>{
  let direct=0,fallback=0;
  const result=await downloadBrowserHls(syntheticPlan(1),undefined,()=>{},async()=>{
    direct++;return new Response(null,{status:403});
  },async()=>{fallback++;return tsPacket(0);});
  assert.equal(direct,1);assert.equal(fallback,1);assert.equal(result.bytes,188);
});

test("signed HLS batch tickets skip repeat manifest requests and preserve exact signed URLs and ordered output",async()=>{
  const cookie=await login(), url="https://media.example.org/test.m3u8?auth=original";
  const manifest="#EXTM3U\n"+Array.from({length:20},(_,i)=>`#EXTINF:1,\n${i}.ts?auth=original-${i}`).join("\n")+"\n#EXT-X-ENDLIST";
  let manifestCalls=0, segmentCalls=0;
  const mock=async source=>{
    if(source===url){manifestCalls++;return new Response(manifest);}
    const parsed=new URL(source),i=Number(parsed.pathname.match(/\d+/)[0]);
    assert.equal(parsed.searchParams.get("auth"),`original-${i}`);segmentCalls++;
    return new Response(tsPacket(i));
  };
  const [plan]=(await (await handleVideoApi(req("resolve",url,cookie),env,mock)).json()).sources;
  assert.equal(plan.batchTickets.length,4);
  const result=await downloadWorkerBatches(plan,undefined,()=>{},async start=>{
    const res=await handleVideoApi(req("hls-chunk",url,cookie,{body:{start,fingerprint:plan.fingerprint,ticket:plan.batchTickets[start/6]}}),env,mock);
    assert.equal(res.status,200);return res;
  });
  assert.equal(manifestCalls,1);assert.equal(segmentCalls,20);
  assert.deepEqual(new Uint8Array(await result.blob.arrayBuffer()),new Uint8Array(Array.from({length:20},(_,i)=>[...tsPacket(i)]).flat()));
});

test("tampered, mismatched and unauthenticated batch proofs are rejected before fetching upstream",async()=>{
  const cookie=await login(), url="https://media.example.org/test.m3u8";
  const mock=async()=>new Response("#EXTM3U\n#EXTINF:1,\n0.ts\n#EXT-X-ENDLIST");
  const [plan]=(await (await handleVideoApi(req("resolve",url,cookie),env,mock)).json()).sources;
  const ticket=plan.batchTickets[0], body={start:0,fingerprint:plan.fingerprint,ticket};
  const never=()=>assert.fail("unauthorized origin request");
  for(const bad of [
    {...body,ticket:{...ticket,payload:ticket.payload.replace("0.ts","1.ts")}},
    {...body,fingerprint:"forged"},
    {...body,start:6},
    {...body,ticket:{...ticket,signature:"0".repeat(64)}}
  ]) {
    assert.equal((await handleVideoApi(req("hls-chunk",url,cookie,{body:bad}),env,never)).status,409);
  }
  assert.equal((await handleVideoApi(req("hls-chunk",url,undefined,{body}),env,never)).status,401);
  assert.equal((await handleVideoApi(req("hls-chunk","https://other.example.org/a.m3u8",cookie,{body}),env,never)).status,409);
});

test("expired genuine tickets safely fall back to fresh manifest and oversized requests are rejected",async()=>{
  const {issueBatchTickets}=await import("../src/hls-tickets.js");
  const {parseHlsPlaylist}=await import("../public/video-helpers.js");
  const cookie=await login(),url="https://media.example.org/test.m3u8";
  const manifest="#EXTM3U\n#EXTINF:1,\n0.ts\n#EXT-X-ENDLIST";
  const plan=await parseHlsPlaylist(manifest,url,env);
  const [ticket]=await issueBatchTickets(url,plan,6,env.ADMIN_PASSWORD,Date.now()-11*60*1000);
  let manifestCalls=0;
  const response=await handleVideoApi(req("hls-chunk",url,cookie,{body:{start:0,fingerprint:plan.fingerprint,ticket}}),env,async source=>{
    if(source===url){manifestCalls++;return new Response(manifest);}
    return new Response(tsPacket(0));
  });
  assert.equal(response.status,200);assert.equal((await response.arrayBuffer()).byteLength,188);assert.equal(manifestCalls,1);
  const oversized=req("hls-chunk",url,cookie,{body:{start:0,fingerprint:plan.fingerprint,ticket:{payload:"x".repeat(17000),signature:"0".repeat(64)}}});
  assert.equal((await handleVideoApi(oversized,env,()=>assert.fail())).status,413);
});

test("overlarge proofs gracefully omit tickets and retain legacy manifest compatibility",async()=>{
  const {issueBatchTickets}=await import("../src/hls-tickets.js");
  const url="https://media.example.org/test.m3u8";
  const segments=Array.from({length:6},(_,i)=>({url:`https://media.example.org/${i}.ts?signature=${"a".repeat(4000)}`,key:null}));
  const tickets=await issueBatchTickets(url,{segments,fingerprint:"a".repeat(64)},6,env.ADMIN_PASSWORD);
  assert.deepEqual(tickets,[null]);
});

test("CORS-blocked origins avoid repeating direct requests for later segments",async()=>{
  let direct=0,fallback=0;
  const result=await downloadBrowserHls(syntheticPlan(32),undefined,()=>{},async()=>{
    direct++;
    throw new TypeError("CORS or network");
  },async segment=>{
    fallback++;
    return tsPacket(Number(new URL(segment.url).pathname.match(/\d+/)[0]));
  });
  assert.ok(direct<=BROWSER_CONCURRENCY);
  assert.equal(fallback,32);
  assert.equal(result.bytes,32*188);
});

test("constrained networks use fewer requests and 429 reduces future browser concurrency",async()=>{
  assert.equal(downloadConcurrency(8,{saveData:true}),2);
  assert.equal(downloadConcurrency(8,{effectiveType:"3g"}),4);
  assert.equal(downloadConcurrency(8,{effectiveType:"4g"}),8);
  let active=0,latePeak=0,first=true;
  const result=await downloadBrowserHls(syntheticPlan(24),undefined,()=>{},async url=>{
    const i=Number(new URL(url).pathname.match(/\d+/)[0]);
    if(i===0&&first){first=false;return new Response(null,{status:429,headers:{"retry-after":"0"}});}
    if(i>=8){active++;latePeak=Math.max(latePeak,active);}
    await pause(10);
    if(i>=8)active--;
    return new Response(tsPacket(i));
  });
  assert.ok(latePeak<=3);assert.equal(result.bytes,24*188);
});

test("explicit source throttling never switches to proxy to ignore long retry-after",async()=>{
  let direct=0,fallback=0;
  await assert.rejects(downloadBrowserHls(syntheticPlan(1),undefined,()=>{},async()=>{
    direct++;return new Response(null,{status:429,headers:{"retry-after":"120"}});
  },async()=>{fallback++;return tsPacket(0);}),/429/);
  assert.equal(direct,1);assert.equal(fallback,0);
});

test("slow direct connections add the relay without refetching completed or active segments",async t=>{
  t.mock.timers.enable({apis:["setInterval"]});
  const seen=[], routes=new Set();
  const stalled=Promise.withResolvers();
  const ready=Promise.withResolvers();
  const result=downloadBrowserHls(syntheticPlan(20),undefined,(_n,_count,_bytes,route)=>routes.add(route),
    async url=>{
      const i=parseInt(new URL(url).pathname.slice(1));
      seen.push(i);
      await stalled.promise;
      return new Response(tsPacket(i));
    },async segment=>{
      const i=parseInt(new URL(segment.url).pathname.slice(1));
      seen.push(i);
      if(i===19)ready.resolve();
      return tsPacket(i);
    });
  assert.equal(seen.length,8);
  t.mock.timers.tick(3000);
  await ready.promise;
  stalled.resolve();
  const {blob}=await result;
  assert.equal(new Set(seen).size,20);
  assert.equal(seen.length,20);
  assert.ok(routes.has("直连 + 中转"));
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),new Uint8Array(Array.from({length:20},(_,i)=>[...tsPacket(i)]).flat()));
});

test("a failed relay probe only returns its own segment to direct download",async t=>{
  t.mock.timers.enable({apis:["setInterval"]});
  const stalled=Promise.withResolvers();
  let relay=0, direct=0;
  const result=downloadBrowserHls(syntheticPlan(18),undefined,()=>{},async()=>{
    direct++;
    await stalled.promise;
    return new Response(tsPacket(1));
  },async()=>{relay++;throw new TypeError("unreachable");});
  t.mock.timers.tick(3000);
  stalled.resolve();
  assert.equal((await result).bytes,18*188);
  assert.equal(relay,1);
  assert.equal(direct,18);
});

test("continuously arriving bytes keep a slow segment alive past 25s",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  let calls=0;
  const result=await downloadBrowserHls(syntheticPlan(1),undefined,()=>{},async (_url,{signal})=>{
    calls++;
    let left=3;
    return new Response(new ReadableStream({
      pull(controller){
        if (!left--) return controller.close();
        t.mock.timers.tick(12000);
        assert.equal(signal.aborted,false);
        controller.enqueue(tsPacket(4));
      }
    },{highWaterMark:0}));
  });
  assert.equal(result.bytes,3*188);
  assert.equal(calls,1);
});
