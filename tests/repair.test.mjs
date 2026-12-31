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
    },async batch(stmts){sql.exec("BEGIN");const rows=[];for(const s of stmts)rows.push(await s.run());sql.exec("COMMIT");return rows;}}};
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
    [{...log,diagnostic:false,diagnosticStatus:"review"}],[{...log,kind:"image"}],[{...log,expired:true}],["bad metadata"]]) {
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

async function localCase(t) {
  const ctx=await context();
  const {api,env,j}=ctx;
  const origin="https://naloia.com", url=origin+"/api/dot/";
  const request=async(path,body,cookie="",token="",from=origin)=>{
    const res=await worker.fetch(new Request(url+path,{method:"POST",headers:{origin:from,cookie,
      "content-type":"application/json",...(token&&{authorization:"Bearer "+token})},body:JSON.stringify(body)}),env);
    return {status:res.status,data:await res.json(),cookie:res.headers.get("set-cookie")?.split(";")[0]};
  };
  async function pair() {
    const init=await request("pair",{});
    await api("dot/approve-device",init.data);
    return (await request("activate",{},init.cookie)).cookie;
  }
  const cookie=await pair();
  const path="local/"+j.id;
  const input={thread:"synthetic-thread",base,ownerRef:"synthetic-owner",confirmed:true,model:"gpt-6.3-astra",
    effort:"high",tier:"standard",plugin:"dye",ticket:j.ticket,rev:j.rev};
  const result={sha,version:"3.4.5",tests:"合成行为回归，未真机验收",plan:"修正模拟布局边界"};
  const post=async(body,code=200,session=cookie)=>{
    const r=await request(path,{...input,...body},session);
    assert.equal(r.status,code,JSON.stringify(r.data));
    return r.data;
  };
  const gh={test:base,main:"c".repeat(40),calls:[],conclusion:"success",status:"completed",mutate:()=>{}};
  const original=globalThis.fetch;
  t.after(()=>{globalThis.fetch=original;});
  env.GITHUB_TOKEN="read-only";
  globalThis.fetch=async (url,init)=>{
    assert.equal(init.method,"GET");
    assert.equal(init.headers.Authorization,"Bearer read-only");
    assert.ok(url.startsWith("https://api.github.com/repos/SOLHK/DYe/"));
    const u=new URL(url), p=u.pathname.split("DYe/")[1];
    gh.calls.push(p);
    const now=new Date(Date.now()+1000).toISOString();
    const tag="Dye_3.4.5", project={full_name:"SOLHK/DYe"};
    let body;
    if(p.startsWith("git/ref/")){
      const ref=p.slice(8);
      body={ref:"refs/"+ref,object:{type:"commit",sha:ref==="heads/test"?gh.test:ref==="heads/main"?gh.main:sha}};
    } else if(p.startsWith("compare/")) {
      const start=p.slice(8,48);
      body={status:start===gh.main?"diverged":"ahead",merge_base_commit:{sha:start},total_commits:1,
        commits:[{sha,parents:[{sha:base}]}],files:[{filename:"control",patch:"-Version: 3.4.4\n+Version: 3.4.5"}]};
    } else if(p==="actions/workflows/build.yml/runs"){
      const commit=u.searchParams.get("head_sha");
      body={workflow_runs:[{head_sha:commit,id:commit===sha?23:22,run_attempt:1,
        path:".github/workflows/build.yml",event:"push",head_branch:"test",repository:project,head_repository:project,
        created_at:commit===sha?now:"2025-01-01T00:00:00Z",updated_at:new Date(Date.now()+60000).toISOString(),status:gh.status,conclusion:gh.conclusion}]};
    } else if(p==="releases/tags/"+tag) {
      body={prerelease:true,draft:false,tag_name:tag,assets:["arm64","arm64e"].map(arch=>({
        name:tag+"_"+arch+".dylib",size:100,state:"uploaded",created_at:now}))};
    } else assert.fail(p);
    gh.mutate(p,body);
    return Response.json(body);
  };
  const row=()=>ctx.sql.prepare("SELECT * FROM feedback_items WHERE id=?").get(j.ticket);
  const job=()=>ctx.sql.prepare("SELECT * FROM ai_jobs WHERE id=?").get(j.id);
  return {...ctx,request,pair,cookie,localPath:path,input,result,post,gh,row,job};
}

test("paired local start, progress, CI and pending acceptance are separate from cloud approval",async t=>{
  const {post,pair,gh,job,row,api,path,result,sql,j,env}=await localCase(t);
  const start=await post({action:"start"});
  assert.equal(start.state,"local_work");
  assert.equal(JSON.parse(row().review_json).status,"in_progress");
  assert.equal((await api("dot/status")).used,1);
  await post({action:"start"},409);
  const progress={action:"progress",rev:start.rev,note:"正在执行合成回归"};
  await post(progress,409,await pair());
  await post({...progress,thread:"different-thread"},409);
  await post({...progress,base:"d".repeat(40)},409);
  await api(path+"/report",{...report,rev:start.rev},409);
  const second=await post(progress);
  assert.match(row().dev_note,/合成回归/);
  gh.test=sha;
  gh.status="in_progress";
  const sync={action:"sync",...result};
  const building=await post({...sync,rev:second.rev});
  assert.equal(building.state,"local_ci");
  gh.status="completed";gh.conclusion="failure";
  const failed=await post({...sync,rev:building.rev});
  assert.equal(failed.state,"local_failed");
  assert.equal(JSON.parse(row().review_json).status,"in_progress");
  gh.conclusion="success";
  const done=await post({...sync,rev:failed.rev});
  assert.equal(done.state,"local_ready");
  assert.equal(done.report.packages.length,2);
  assert.equal(done.report.startedAt,start.report.startedAt);
  assert.equal(done.report.verified,undefined);
  assert.equal(done.report.reproduced,undefined);
  assert.equal(done.report.deviceAccepted,false);
  assert.equal(job().lease,"");
  assert.equal(job().decision,"");
  assert.equal(job().rev,done.rev);
  assert.match(row().dev_note,/待真机验收/);
  assert.equal(JSON.parse(row().review_json).history.length,5);
  assert.equal(JSON.parse(row().review_json).status,"ready_for_release");
  assert.equal(sql.prepare("SELECT count(*) n FROM ai_audit WHERE actor LIKE 'local-%'").get().n,5);
  await post({...sync,rev:done.rev},409);
  await api("ai-admin/jobs/"+j.id+"/decision",{action:"approve",rev:done.rev,ticket:j.ticket,sha},409);
  const before=gh.calls.length;
  await maintain(env);
  assert.equal(gh.calls.length,before);
});

test("local backfill binds exact historical test build, never claims a legacy job or reads attachments",async t=>{
  const {post,gh,row,job,sql,env,j,result,api}=await localCase(t);
  sql.prepare("UPDATE feedback_items SET attachments_json='[]' WHERE id=?").run(j.ticket);
  await post({action:"start"},409);
  env.FEEDBACK_BUCKET.head=()=>assert.fail("unexpected attachment read");
  gh.test="d".repeat(40);
  const sync=await post({action:"backfill",...result});
  assert.equal(sync.report.backfill,true);
  assert.equal(sync.report.startedAt,undefined);
  assert.equal(job().runs,0);
  assert.equal(job().lease,"");
  assert.equal((await api("dot/status")).used,0);
  assert.equal(JSON.parse(row().review_json).history.length,1);
  assert.match(row().dev_note,/补录/);
  assert.equal(sql.prepare("SELECT dev_note FROM feedback_items WHERE type='feature'").get().dev_note,"");
  assert.equal(gh.calls.filter(p=>p.startsWith("actions/")).length,2);
});

test("local entry refuses bearer, key login, foreign origin, wrong identity, stale quota and cloud leases",async t=>{
  const {post,request,cookie,localPath,env,input,gh,claim,sql,j,api}=await localCase(t);
  const body={...input,action:"start"};
  assert.equal((await request(localPath,body,"",env.DOT_TOKEN)).status,403);
  assert.equal((await request(localPath,body,cookie,"","https://example.test")).status,401);
  const direct=await request("login",{},"",env.DOT_TOKEN);
  await post(body,403,direct.cookie);
  await api("ai-admin/"+localPath,body,403);
  for(const bad of [{model:"other"},{effort:"low"},{tier:"fast"},{confirmed:false},{ownerRef:""},{base:"abc"},
    {plugin:"honggo"},{verified:true},{reproduced:true},{thread:""}]) await post({...body,...bad},400);
  await post({...body,ticket:"bug_wrong"},409);
  assert.equal(gh.calls.length,0);
  await post({...body,base:"b".repeat(40)},409);
  sql.exec("UPDATE ai_settings SET daily=0");
  await post(body,409);
  sql.exec("UPDATE ai_settings SET daily=4");
  const c=await claim();
  await post({...body,rev:c.job.rev},409);
  sql.exec("UPDATE ai_jobs SET expires=1");
  await post({...body,rev:c.job.rev},409);
  assert.equal(sql.prepare("SELECT state FROM ai_jobs WHERE id=?").get(j.id).state,"analyzing");
  sql.exec("UPDATE ai_settings SET enabled=0");
  await post(body,423);
});

test("unproved test results never mutate the job or ticket",async t=>{
  const {post,gh,job,row,result,sql}=await localCase(t);
  const before=job(), feedback=row(), body={...result,action:"backfill"};
  gh.test=sha;
  for(const bad of [{sha:base},{sha:"deadbeef"},{version:"3.4"},{tests:""}]) await post({...body,...bad},400);
  await post({...body,version:"3.4.6"},409);
  gh.main=sha;await post(body,409);gh.main="c".repeat(40);
  for(const change of [
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].head_branch="main";},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].head_repository.full_name="other/fork";},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].head_sha="f".repeat(40);},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].status="queued";},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].conclusion="failure";},
    (p,b)=>{if(p.startsWith("compare/")) b.status="behind";},
    (p,b)=>{if(p.startsWith("git/ref/tags")) b.object.sha=base;},
    (p,b)=>{if(p.startsWith("releases/")) b.prerelease=false;},
    (p,b)=>{if(p.startsWith("releases/")) b.assets[1].name=b.assets[0].name;},
    (p,b)=>{if(p.startsWith("releases/")) b.assets[1].created_at="2100-01-01T00:00:00Z";},
    (p,b)=>{if(p.startsWith("releases/")) b.assets[1].size=0;}
  ]) {gh.mutate=change;await post(body,409);}
  assert.deepEqual(job(),before);
  assert.deepEqual(row(),feedback);
  gh.mutate=p=>{if(p.startsWith("releases/")) sql.exec("UPDATE ai_settings SET enabled=0,rev=rev+1");};
  await post(body,409);
  assert.deepEqual(job(),before);
  assert.deepEqual(row(),feedback);
});

test("local work cannot resume after expiry, session revocation or a concurrent ticket edit",async t=>{
  const {post,sql,job,row,gh,result,j}=await localCase(t);
  const start=await post({action:"start"});
  const sync={...result,action:"sync",rev:start.rev};
  gh.test=sha;
  sql.exec("UPDATE ai_jobs SET expires=unixepoch()-1");
  await post(sync,409);
  sql.exec("UPDATE ai_jobs SET expires=unixepoch()+100");
  const unchanged=job();
  gh.mutate=p=>{
    if(p.startsWith("releases/")) sql.prepare("UPDATE feedback_items SET updated_at='newer' WHERE id=?").run(j.ticket);
  };
  await post(sync,409);
  assert.deepEqual(job(),unchanged);
  assert.equal(row().updated_at,"newer");
  sql.prepare("UPDATE feedback_items SET updated_at=? WHERE id=?").run(unchanged.source,j.ticket);
  gh.mutate=p=>{if(p.startsWith("releases/")) sql.exec("DELETE FROM dot_sessions");};
  await post(sync,409);
  assert.deepEqual(job(),unchanged);
  assert.equal(JSON.parse(row().review_json).history.length,1);
});

async function reviewedCase(t,{viaBot=false,action="approve",code=false}={}) {
  const c=await localCase(t);
  const {j,path,api,claim,job,gh,env}=c;
  const {job:claimed,lease,policy}=await claim();
  const running=await api(path+"/dispatch",{rev:claimed.rev,lease,thread:"earlier-cloud",...policy});
  const review=await api(path+"/report",{rev:running.rev,lease,action:"review",note:"等待所有者确认",
    ...(code && {sha,base,version:c.result.version})});
  if(viaBot) await api("ai-bot/decision/"+j.id,{admin:123,rev:review.rev,prefix:"none",action});
  else if(action) await api("ai-admin/jobs/"+j.id+"/decision",{ticket:j.ticket,rev:review.rev,sha:review.sha,action});
  gh.test=sha;
  env.FEEDBACK_BUCKET=new Proxy({},{get:()=>assert.fail("no attachment access during backfill")});
  return {...c,body:{...c.result,action:"backfill",rev:job().rev}};
}

test("single historical backfill preserves approval, prior audit, permissions and usage",async t=>{
  const {api,j,sql,job,row,post,body}=await reviewedCase(t);
  const approved=job();
  assert.equal(approved.decision,"resume");
  const afterMedia=await api("ai-admin/jobs/"+j.id+"/media",{rev:approved.rev,allow:true});
  const audit=()=>sql.prepare("SELECT * FROM ai_audit WHERE job=? ORDER BY seq").all(j.id);
  const before=audit();
  const used=(await api("dot/status")).used;
  sql.prepare("UPDATE feedback_items SET attachments_json=? WHERE id=?").run('[{"expired":true}]',j.ticket);
  await post(body,409);
  const done=await post({...body,rev:afterMedia.rev});
  assert.equal(done.state,"local_ready");
  assert.equal(done.report.approvalRev,approved.rev);
  assert.equal(done.report.deviceAccepted,false);
  assert.equal(done.report.startedAt,undefined);
  assert.equal(job().decision,"resume");
  assert.equal(job().media,1);
  assert.equal(job().runs,approved.runs);
  assert.equal(job().lease,"");
  assert.equal(job().expires,0);
  assert.equal((await api("dot/status")).used,used);
  assert.deepEqual(audit().slice(0,-1),before);
  assert.equal(audit().at(-1).actor,"local-backfill");
  assert.equal(JSON.parse(row().review_json).history.length,1);
  assert.equal(row().attachments_json,'[{"expired":true}]');
  await post({...body,rev:done.rev},409);
});

test("owner bot approval and historical test lineage work without a new claim",async t=>{
  const {post,body,job,gh}=await reviewedCase(t,{viaBot:true});
  gh.test="e".repeat(40);
  assert.equal(job().actor,"telegram:123");
  const result=await post(body);
  assert.equal(result.report.approvalRev,body.rev);
  assert.equal(result.report.backfill,true);
  assert.equal(job().runs,1);
});

test("no historical backfill for a pending review, rejection, reanalysis or prior code",async t=>{
  for(const options of [{action:null},{action:"reject"},{action:"reanalyze"},{code:true}]) {
    const {job,row,post,body,gh}=await reviewedCase(t,options);
    const before=[job(),row()];
    await post(body,409);
    assert.deepEqual([job(),row()],before);
    assert.equal(gh.calls.length,0);
  }
});

test("historical backfill requires intact approval evidence and a separate local authorization",async t=>{
  const {post,sql,j,body,gh,job,row}=await reviewedCase(t);
  await post({...body,confirmed:false},400);
  await post({...body,ownerRef:""},400);
  await post({...body,thread:"earlier-cloud"},409);
  await post({action:"start",rev:body.rev},409);
  for(const change of [
    "DELETE FROM ai_audit WHERE state='review'",
    "UPDATE ai_audit SET actor='dot' WHERE rev=5",
    "UPDATE ai_audit SET state='failed' WHERE rev=3",
    "UPDATE ai_audit SET state='rejected' WHERE rev=3",
    "UPDATE ai_audit SET state='building' WHERE rev=3",
    "UPDATE ai_audit SET report=json_object('revertOf','old') WHERE state='review'",
    "UPDATE ai_audit SET report=json_object('build','failure') WHERE state='review'",
    "UPDATE ai_jobs SET runs=3",
    "UPDATE ai_jobs SET failures=1",
    "UPDATE ai_jobs SET lease='other',expires=unixepoch()+300",
    "UPDATE ai_jobs SET lease='expired',expires=1",
    "UPDATE ai_jobs SET decision='modify'",
    "UPDATE ai_jobs SET source='stale'",
    "UPDATE feedback_items SET review_json=json_object('status','rejected')"
  ]) {
    sql.exec("SAVEPOINT scenario");
    sql.exec(change);
    const snapshot=[job(),row()];
    await post(body,409);
    assert.deepEqual([job(),row()],snapshot);
    sql.exec("ROLLBACK TO scenario; RELEASE scenario");
  }
  assert.equal(gh.calls.length,0);
  sql.prepare("INSERT INTO ai_jobs(id,ticket,plugin,source,report) VALUES('other','other','dye','old',?)")
    .run(JSON.stringify({source:"local",ownerRef:"synthetic-owner"}));
  await post(body,409);
  assert.equal(job().state,"queued");
  assert.equal(sql.prepare("SELECT count(*) n FROM ai_audit WHERE job=? AND actor='local-backfill'").get(j.id).n,0);
});

test("historical backfill rejects pre-approval builds, failed CI, bad assets and concurrent claims",async t=>{
  const {post,body,sql,gh,job,row,j}=await reviewedCase(t);
  // The 2020 run below postdates ticket creation but predates owner approval.
  sql.prepare("UPDATE feedback_items SET created_at='2019-01-01T00:00:00Z' WHERE id=?").run(j.ticket);
  const before=[job(),row()];
  for(const mutate of [
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].created_at="2020-01-01T00:00:00Z";},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].conclusion="failure";},
    (p,b)=>{if(p.startsWith("actions/")) b.workflow_runs[0].head_branch="main";},
    (p,b)=>{if(p.startsWith("releases/")) b.assets.pop();}
  ]) {
    gh.mutate=mutate;
    await post(body,409);
    assert.deepEqual([job(),row()],before);
  }
  gh.mutate=p=>{
    if(p.startsWith("releases/")) sql.exec("UPDATE ai_jobs SET rev=rev+1,state='analyzing',actor='claim',lease='other',expires=unixepoch()+300");
  };
  await post(body,409);
  assert.equal(job().lease,"other");
  assert.equal(job().state,"analyzing");
  assert.deepEqual(row(),before[1]);
});

test("a real upload with ambiguous log evidence stays pending across scans and cannot be enqueued",async()=>{
  const {env,api,sql}=await context();
  const data=new FormData();
  data.append("file",new File(['{"entries":[{"timestamp":1730000000,"event":"synthetic"'],"partial.json"));
  const {attachment}=await (await worker.fetch(new Request("https://example.test/api/feedback/upload",{method:"POST",body:data}),env)).json();
  const {item}=await api("feedback",{type:"bug",pluginId:"dye",title:"合成记录",description:"不完整的合成日志",attachments:[attachment]},201);
  assert.equal(item.logReview,true);
  const row=()=>sql.prepare("SELECT * FROM feedback_items WHERE id=?").get(item.id);
  const before=row();
  assert.equal((await api("ai-admin/scan",{})).created,0);
  await api("dot/tickets/"+item.id,null,409);
  await api("ai-admin/tickets/"+item.id+"/enqueue",{},409);
  assert.equal(sql.prepare("SELECT count(*) n FROM ai_jobs WHERE ticket=?").get(item.id).n,0);
  assert.deepEqual(row(),before);
});
