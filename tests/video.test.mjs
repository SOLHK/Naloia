import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";
import { extractVideoSources, handleVideoApi } from "../src/video.js";

const env = { ADMIN_PASSWORD: "test-password", VIDEO_ALLOWED_HOSTS: "media.example.org,cdn.example.org" };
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
    body: JSON.stringify({ url, authorized: true, ...extras.body })
  });
}

test("video endpoints reject unsigned and forged sessions without fetching", async () => {
  for (const path of ["resolve", "download"]) {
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

test("extracts permitted explicit video sources, resolves relative URLs and rejects unapproved hosts", () => {
  const sources = extractVideoSources(`
    <video src="/clips/a.mp4?x=1&amp;y=2"><source src="https://cdn.example.org/a.webm">
    <source src="/media/a.m3u8"><source src="https://unapproved.example.org/no.mp4"></video>
    <meta property="og:video" content="https://cdn.example.org/a.webm">
    <script>const fake='<video src="/bad.mp4">';</script>`,
    "https://media.example.org/page", env);
  assert.deepEqual(sources.map(s => [s.url,s.format,s.downloadable]), [
    ["https://media.example.org/clips/a.mp4?x=1&y=2","MP4",true],
    ["https://cdn.example.org/a.webm","WEBM",true],
    ["https://media.example.org/media/a.m3u8","HLS",false]
  ]);
});

test("blocks bad URLs, unauthorized downloads, cross-site requests, unconfigured hosts, and redirect escapes", async () => {
  const cookie = await login();
  const never = () => assert.fail("unexpected external fetch");
  for (const url of ["http://media.example.org/a.mp4", "https://127.0.0.1/a.mp4", "https://media.example.org:8080/a.mp4", "https://user@media.example.org/a.mp4", "https://media.example.org.evil.org/a.mp4"]) {
    assert.equal((await handleVideoApi(req("resolve",url,cookie),env,never)).status,403);
  }
  assert.equal((await handleVideoApi(req("resolve","https://media.example.org/a.mp4",cookie,{body:{authorized:false}}),env,never)).status,400);
  assert.equal((await handleVideoApi(req("download","https://media.example.org/a.mp4",cookie,{headers:{origin:"https://other.example"}}),env,never)).status,403);
  assert.equal((await handleVideoApi(req("resolve","https://media.example.org/a.mp4",cookie),{ADMIN_PASSWORD:env.ADMIN_PASSWORD},never)).status,503);
  let calls = 0;
  const response = await handleVideoApi(req("resolve","https://media.example.org/page",cookie),env,async () => {
    calls++;
    return new Response(null,{status:302,headers:{location:"https://unapproved.example.org/a.mp4"}});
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
  const hls = await handleVideoApi(req("download","https://media.example.org/a.m3u8",cookie),env,() => assert.fail());
  assert.equal(hls.status,415);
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
    body:new URLSearchParams({url:"https://media.example.org/a.mp4",authorized:"true"})});
  const response = await handleVideoApi(form,env,async () => new Response("mock",{headers:{"content-type":"video/mp4"}}));
  assert.equal(response.status,200);
});
