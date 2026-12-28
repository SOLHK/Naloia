import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../src/worker.js";
import { maintain } from "../src/repair.js";

const base="a".repeat(40),sha="b".repeat(40);
const report={sha,base,version:"3.4.5",action:"build",cause:"边界计算错误",plan:"修正取整",tests:"宽度 320 旧版失败，新版通过",verified:true,reproduced:true,risk:"low"};
async function context() {
  const sql=new DatabaseSync(":memory:");
  for(const name of ["0001_feedback","0002_user_accounts","0003_repair"])
    sql.exec(readFileSync(new URL("../migrations/"+name+".sql",import.meta.url),"utf8"));
  const env={ADMIN_PASSWORD:"local",DOT_TOKEN:"d".repeat(48),AI_BOT_TOKEN:"b".repeat(48),AI_TEST_TOKEN:"fake",
    DB:{prepare(query){
      const stmt=sql.prepare(query);
      let params=[];
      return {bind(...p){params=p;return this;},first:async()=>stmt.get(...params),all:async()=>({results:stmt.all(...params)}),
        run:async()=>({meta:stmt.run(...params)})};
    },async batch(stmts){sql.exec("BEGIN");for(const s of stmts)await s.run();sql.exec("COMMIT");}}};
  const origin="https://naloia.com";
  let cookie="";
  async function api(path,data,status=200) {
    const r=await worker.fetch(new Request(origin+"/api/"+path,{method:data?"POST":"GET",
      headers:{origin,cookie,"content-type":"application/json",authorization:"Bearer "+(path.startsWith("ai-bot")?env.AI_BOT_TOKEN:env.DOT_TOKEN)},
      body:data?JSON.stringify(data):undefined}),env);
    if(path==="admin/login")cookie=r.headers.get("set-cookie").split(";")[0];
    const out=await r.json();
    assert.equal(r.status,status,path+" "+JSON.stringify(out));
    return out;
  }
  await api("admin/login",{password:"local"});
  const input={type:"bug",pluginId:"dye",pluginVersion:"3.4.4",deviceEnv:"iOS",title:"测试布局",description:"旋转时宽度错误 test@example.com",contact:"private"};
  const {item}=await api("feedback",input,201);
  await api("feedback",{...input,type:"feature"},201);
  await api("dot/jobs",null,423);
  await api("ai-admin/settings",{rev:0,enabled:true,plugins:["dye"],minutes:60,daily:4});
  await api("dot/scan",{});
  const j=(await api("dot/jobs")).items[0];
  const path="dot/jobs/"+j.id;
  const get=()=>api(path).then(d=>d.job);
  const claim=async()=>api(path+"/claim",{rev:(await get()).rev});
  const send=async(data)=>{const c=await claim();return api(path+"/report",{...data,rev:c.job.rev,lease:c.lease});};
  return {env,api,sql,j,path,item,get,claim,send};
}

function github(conclusion="success") {
  let current=base;
  const writes=[];
  const fetch=async (url,init)=>{
    assert.ok(url.startsWith("https://api.github.com/repos/SOLHK/DYe/"));
    const u=new URL(url),p=u.pathname;
    if(init.method==="PATCH") {
      assert.equal(p,"/repos/SOLHK/DYe/git/refs/heads/test");
      assert.deepEqual(JSON.parse(init.body),{sha,force:false});
      writes.push(sha);
      current=sha;
    }
    if(p.includes("/git/"))return Response.json({object:{sha:p.endsWith("/test")?current:sha}});
    if(p.includes("/compare/"))return Response.json({status:"ahead",merge_base_commit:{sha:base},total_commits:1,
      commits:[{sha,commit:{message:"fix layout"}}],
      files:["src/Layout.m","tests/layout.m","control"].map(filename=>({filename,patch:filename==="control"?"+Version: 3.4.5":"+round(width)",changes:2}))});
    if(p.includes("/releases/"))return Response.json({prerelease:true,assets:["arm64","arm64e"].map(arch=>({name:"Dye_3.4.5_"+arch+".dylib",size:99,state:"uploaded"}))});
    return Response.json({workflow_runs:[{status:"completed",conclusion,id:123,event:"push",path:".github/workflows/build.yml",
      head_sha:sha,head_branch:u.searchParams.get("branch"),head_repository:{full_name:"SOLHK/DYe"}}]});
  };
  return {fetch,writes};
}

test("bug intake, exclusive lease, exact SHA approval, simulated CI and private user update",async()=>{
  const {env,api,j,item,path,get,sql}=await context();
  const tickets=await api("dot/tickets?limit=1");
  assert.equal((await api("dot/tickets?cursor="+encodeURIComponent(tickets.cursor))).items.length,0);
  const info=await api("dot/tickets/"+item.id);
  assert.doesNotMatch(JSON.stringify(info),/example.com|private|trackingCode|authorName|contact/);
  assert.equal((await api("dot/tickets/"+item.id+"/enqueue",{})).id,j.id);
  assert.equal((await api("dot/jobs")).items.length,1);
  const responses=await Promise.all([1,2].map(()=>worker.fetch(new Request("https://naloia.com/api/"+path+"/claim",
    {method:"POST",headers:{authorization:"Bearer "+env.DOT_TOKEN,"content-type":"application/json"},body:JSON.stringify({rev:j.rev})}),env)));
  assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
  const {lease,job}=await responses.find(r=>r.ok).json();
  await api(path+"/report",{rev:job.rev,lease:"wrong",...report},409);
  await api(path+"/report",{rev:job.rev,lease,...report,risk:"medium"});
  const gh=github();
  await maintain(env,gh.fetch);
  assert.equal((await get()).state,"review");
  assert.equal(gh.writes.length,0);
  const card=(await api("ai-bot/next",{})).job;
  const body={admin:123,rev:card.rev,prefix:sha.slice(0,10),action:"approve"};
  await api("ai-bot/decision/"+j.id,{...body,prefix:"abc"},409);
  await api("ai-bot/decision/"+j.id,body);
  await api("ai-bot/decision/"+j.id,body,409);
  await maintain(env,gh.fetch);
  assert.equal((await get()).state,"publishing");
  await maintain(env,gh.fetch);
  assert.deepEqual(gh.writes,[sha]);
  assert.equal((await get()).state,"fixed");
  assert.equal((await get()).report.packages.length,2);
  assert.equal(JSON.parse(sql.prepare("SELECT review_json FROM feedback_items WHERE id=?").get(item.id).review_json).status,"ready_for_release");
  const rollback=await api("ai-admin/jobs/"+j.id+"/rollback",{rev:(await get()).rev});
  await api("ai-admin/jobs/"+j.id+"/decision",{ticket:j.ticket,sha,action:"approve",rev:rollback.rev});
  assert.equal((await get()).report.revertOf,sha);
  assert.equal((await get()).state,"queued");
});
test("three failed builds stop and require review",async()=>{
  const {env,send,get}=await context();
  const gh=github("failure");
  for(let i=1;i<=3;i++) {
    await send(report);
    await maintain(env,gh.fetch);
    assert.equal((await get()).state,i===3?"review":"queued");
  }
  assert.equal(gh.writes.length,0);
});
test("compile-only report cannot merge, stale feedback cannot be approved",async()=>{
  const {env,send,get,api,j}=await context();
  await send({...report,reproduced:false});
  const gh=github();
  await maintain(env,gh.fetch);
  const current=await get();
  assert.equal(current.state,"review");
  await api("ai-admin/jobs/"+j.id+"/decision",{rev:current.rev,sha,ticket:j.ticket,action:"approve"},409);
  assert.equal(gh.writes.length,0);
});
test("verified low-risk fix can fast forward only test; Dot cannot approve or grant media",async()=>{
  const {env,send,get,api,path,j}=await context();
  await api(path+"/decision",{rev:1,action:"approve"},409);
  await api(path+"/media",{rev:1,allow:true},409);
  await api("dot/tickets/"+j.ticket+"/media/0",null,403);
  await send(report);
  const gh=github();
  await maintain(env,gh.fetch);
  assert.equal((await get()).state,"publishing");
  assert.deepEqual(gh.writes,[sha]);
});
