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
  for(const name of ["0001_feedback","0002_user_accounts","0003_repair","0004_dot_sessions"])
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
  const uploads=new Map();
  env.FEEDBACK_BUCKET={
    async put(key,buffer,meta){ uploads.set(key,{...meta,size:buffer.byteLength}); },
    async head(key){ return uploads.get(key); }
  };
  const fd=new FormData();
  fd.append("file",new File(["12:00:00 [INFO] synthetic event"],"sample.log"));
  const {attachment}=await (await worker.fetch(new Request(origin+"/api/feedback/upload",{method:"POST",body:fd}),env)).json();
  const input={type:"bug",attachments:[attachment],pluginId:"dye",pluginVersion:"3.4.4",deviceEnv:"iOS",title:"测试布局",description:"旋转时宽度错误 test@example.com",contact:"private"};
  const {item}=await api("feedback",input,201);
  await api("feedback",{...input,type:"feature",attachments:[]},201);
  await api("dot/jobs",null,423);
  await api("ai-admin/settings",{rev:0,enabled:true,plugins:["dye"],minutes:60,daily:4});
  await api("dot/scan",{});
  const j=(await api("dot/jobs")).items[0];
  const path="dot/jobs/"+j.id;
  const get=()=>api(path).then(d=>d.job);
  const claim=async()=>api(path+"/claim",{rev:(await get()).rev});
  const send=async(data)=>{
    const c=await claim();
    const run=await api(path+"/dispatch",{...c.policy,thread:"test-run-"+c.job.runs,rev:c.job.rev,lease:c.lease});
    return api(path+"/report",{...data,rev:run.rev,lease:c.lease});
  };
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
      files:["src/Layout.m","tests/layout.m","control"].map(filename=>({filename,patch:filename==="control"?"-Version: 3.4.4\n+Version: 3.4.5":"+round(width)",changes:2}))});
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
  await api(path+"/report",{rev:job.rev,lease,...report},409);
  await api(path+"/dispatch",{rev:job.rev,lease,thread:"cloud-test",model:"gpt-6.3-astra",effort:"low"},400);
  const run=await api(path+"/dispatch",{rev:job.rev,lease,thread:"cloud-test",model:"gpt-6.3-astra",effort:"high"});
  await api(path+"/report",{rev:run.rev,lease,...report,risk:"medium"});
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

test("paired browser is origin-bound, single-use and revocable; paused simulation cannot touch feedback",async()=>{
  const {env,api,sql}=await context();
  sql.exec("UPDATE ai_settings SET enabled=0,plugins='[]'");
  const origin="https://naloia.com";
  async function call(path,cookie="",data,code=200,from=origin) {
    const r=await worker.fetch(new Request(origin+"/api/dot/"+path,{method:data?"POST":"GET",
      headers:{cookie,origin:from,"content-type":"application/json"},body:data?JSON.stringify(data):undefined}),env);
    assert.equal(r.status,code,path);
    return {out:await r.json(),cookie:r.headers.get("set-cookie")?.split(";")[0]};
  }
  await call("status","",null,401);
  const pair=await call("pair","",{});
  await call("activate",pair.cookie,{},403);
  await api("dot/approve-device",pair.out);
  const {cookie}=await call("activate",pair.cookie,{});
  await call("activate",pair.cookie,{},403);
  await call("scan",cookie,{},401,"https://evil.example");
  assert.equal((await call("scan",cookie,{})).out.created,0);
  await call("jobs",cookie,null,423);
  await call("simulations/create",cookie,{},403);
  const {batch}=await api("dot/simulations/create",{});
  const sim=async (op,rev,extra={},status=200)=>(await call("simulations/"+op,cookie,{rev,batch,...extra},status)).out;
  assert.equal((await sim("claim",1)).items.length,4);
  await sim("claim",1,{},409);
  await api("dot/simulations/dispatch",{batch,rev:2},409);
  await sim("dispatch",2);
  const orig=globalThis.fetch;
  let reads=0;
  try {
    globalThis.fetch=async(url,init)=>{
      assert.match(url,/^https:\/\/api.github.com\/repos\/SOLHK\/(DYe|Honggo|WeChatStyle|FanqieX)\/git\/ref\/heads\/test$/);
      assert.equal(init.method,undefined);
      reads++;
      return Response.json({object:{sha}});
    };
    const heads={dye:sha,honggo:sha,fanqiex:sha,wechatstyle:sha};
    await sim("report",3,{heads:{...heads,dye:base}},409);
    const done=await sim("report",3,{heads});
    assert.ok(done.items.every(j=>j.state==="simulation_done" && j.sha===sha));
    assert.equal(reads,8);
    await sim("report",3,{heads},409);
  } finally {globalThis.fetch=orig;}
  assert.equal(sql.prepare("SELECT count(*) n FROM feedback_items").get().n,2);
  assert.equal(sql.prepare("SELECT enabled FROM ai_settings").get().enabled,0);
  assert.equal((await api("ai-bot/next",{})).job,null);
  await call("logout",cookie,{});
  await call("status",cookie,null,401);
});

test("downgrade, unchanged version and Honggo overflow never reach test",async()=>{
  const {inspectBuild}=await import("../src/repair-github.js");
  for(const [plugin,old,version] of [["dye","3.4.5","3.4.5"],["fanqiex","2.2.0","2.1.9"],
      ["honggo","2.0.9","2.0.10"],["wechatstyle","1.9.0","1.8.9"]]){
    const project={dye:"DYe",fanqiex:"FanqieX",wechatstyle:"WeChatStyle",honggo:"Honggo"}[plugin];
    const workflow={dye:"build",fanqiex:"verify",wechatstyle:"build-dylib",honggo:"ios"}[plugin];
    const identity={fanqiex:"VERSION",honggo:"src/HonggoVersion.h"}[plugin]||"control";
    const line=v=>plugin==="honggo"?'#define HG_PLUGIN_VERSION @"'+v+'"':plugin==="fanqiex"?v:"Version: "+v;
    const request=async(url,init)=>{
      assert.equal(init.method,"GET");
      if(url.includes("/git/")) return Response.json({object:{sha:url.endsWith("/heads/test")?base:sha}});
      if(url.includes("/compare/")) return Response.json({status:"ahead",merge_base_commit:{sha:base},total_commits:1,
        commits:[{sha,commit:{message:"fix"}}],files:[{filename:identity,patch:"-"+line(old)+"\n+"+line(version)}]});
      return Response.json({workflow_runs:[{head_repository:{full_name:"SOLHK/"+project},head_sha:sha,
        head_branch:"ai/test",event:"push",path:".github/workflows/"+workflow+".yml",status:"completed",conclusion:"success"}]});
    };
    const res=await inspectBuild({}, {plugin,branch:"ai/test",base,sha,report:JSON.stringify({...report,version})},request);
    assert.match(res.note,/版本必须递增/);
  }
});

test("unverified tickets and existing jobs stay out of Dot, without rejecting or changing history",async()=>{
  const {api,sql,j,path,item,claim,env}=await context();
  const saved=sql.prepare("SELECT * FROM feedback_items WHERE id=?").get(item.id);
  const replace=sql.prepare("UPDATE feedback_items SET attachments_json=? WHERE id=?");
  const log=JSON.parse(saved.attachments_json)[0];
  for(const evidence of [[],[{expired:true}],[{...log,diagnostic:undefined}],[{...log,size:0}],
    [{...log,kind:"image"}],[{...log,expired:true}],["bad metadata"]]) {
    replace.run(JSON.stringify(evidence),item.id);
    assert.equal((await api("dot/tickets")).items.length,0);
    assert.equal((await api("dot/jobs")).items.length,0);
    await api("dot/tickets/"+item.id,null,409);
    await api("ai-admin/tickets/"+item.id+"/enqueue",{},409);
    await api(path+"/claim",{rev:j.rev},409);
    assert.equal((await api("ai-admin/jobs/"+j.id)).job.runs,0);
  }
  replace.run(saved.attachments_json,item.id);
  const head=env.FEEDBACK_BUCKET.head;
  env.FEEDBACK_BUCKET.head=async()=>null;
  await api(path+"/claim",{rev:j.rev},409);
  env.FEEDBACK_BUCKET.head=head;
  const {job,policy,lease}=await claim();
  env.FEEDBACK_BUCKET.head=async()=>null;
  await api(path+"/dispatch",{rev:job.rev,thread:"synthetic-run",...policy,lease},409);
  env.FEEDBACK_BUCKET.head=head;
  replace.run("[]",item.id);
  await api(path+"/dispatch",{rev:job.rev,thread:"synthetic-run",...policy,lease},409);
  assert.equal(sql.prepare("SELECT state FROM ai_jobs").get().state,"analyzing");
  assert.deepEqual({...sql.prepare("SELECT * FROM feedback_items WHERE id=?").get(item.id)},{...saved,attachments_json:"[]"});
});

test("scan skips a full page of legacy reports and still finds a verified Bug",async()=>{
  const {api,sql,item}=await context();
  const insert=sql.prepare(`INSERT INTO feedback_items(id,type,plugin_id,title,description,attachments_json,created_at,updated_at)
    SELECT ?,'bug','dye',?,'测试提交',?,created_at,updated_at FROM feedback_items WHERE id=?`);
  for(let i=0;i<24;i++) insert.run("legacy"+i,"old"+i,"[]",item.id);
  const log=sql.prepare("SELECT attachments_json FROM feedback_items WHERE id=?").get(item.id).attachments_json;
  insert.run("new","new",log,item.id);
  assert.equal((await api("ai-admin/scan",{})).created,1);
  assert.equal(sql.prepare("SELECT count(*) n FROM ai_jobs WHERE ticket LIKE 'legacy%'").get().n,0);
  assert.equal(sql.prepare("SELECT state FROM ai_jobs WHERE ticket='new'").get().state,"queued");
  assert.equal(sql.prepare("SELECT count(*) n FROM feedback_items WHERE id LIKE 'legacy%' AND status='pending'").get().n,24);
});
