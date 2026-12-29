import { flows,repo } from "./repair-github.js";
import { sessionLease } from "./dot-session.js";

const plugins=Object.keys(flows);
const scope="ticket GLOB 'simulation_cloud_*'";
const paused="(SELECT enabled FROM ai_settings WHERE id=1)=0";
const count=plugins.length;

// A simulation never enters the real queue, Telegram review, build polling or feedback table.
export async function simulate(env,op,b,session,fail,request=fetch) {
  const db=env.DB;
  if(op==="create") {
    if(session) fail(403,"仅专用密钥可建模拟工单");
    const batch=crypto.randomUUID().replaceAll("-","").slice(0,16);
    await db.batch(plugins.map(p=>db.prepare(`INSERT INTO ai_jobs(id,ticket,plugin,source,state,actor)
      SELECT ?,?,?,?,'sim_queued','simulation' WHERE ${paused}`)
      .bind(crypto.randomUUID().slice(0,18),"simulation_cloud_"+batch+"_"+p,p,batch)));
    return {batch};
  }
  const latest=await db.prepare(`SELECT source FROM ai_jobs WHERE ${scope} ORDER BY rowid DESC LIMIT 1`).first();
  if(!latest) {
    if(op) fail(404,"无模拟工单");
    return {items:[]};
  }
  const batch=latest.source;
  const lease=await sessionLease(env,session||"service",batch,1);
  const rows=async()=>(await db.prepare(`SELECT plugin,state,lease,expires,rev,sha,report FROM ai_jobs
    WHERE ${scope} AND source=? ORDER BY rowid`).bind(batch).all()).results;
  const describe=async()=>({batch,items:(await rows()).map(j=>({
    plugin:j.plugin,repo:repo(j.plugin),workflow:flows[j.plugin],state:j.state,rev:j.rev,
    mine:j.lease===lease,expires:j.expires,sha:j.sha,report:JSON.parse(j.report)
  }))});
  if(!op) return describe();
  if(b.batch!==batch || !Number.isInteger(b.rev)) fail(409,"批次或修订已变化");
  const next={claim:"sim_claimed",dispatch:"sim_running",report:"simulation_done"}[op];
  if(!next || !["claim","dispatch","report"].includes(op)) fail(404,"操作无效");
  const jobs=await rows(), now=Math.floor(Date.now()/1000);
  const valid=j=>j.rev===b.rev && (op==="claim" ?
    j.state==="sim_queued" || (["sim_claimed","sim_running"].includes(j.state) && j.expires<=now) :
    j.state===(op==="dispatch"?"sim_claimed":"sim_running") && j.lease===lease && j.expires>now);
  if(jobs.length!==count || !jobs.every(valid)) fail(409,"租约或任务状态已变化");
  const results={};
  if(op==="report") {
    for(const p of plugins) {
      const sha=b.heads?.[p];
      if(typeof sha!=="string" || !/^[a-f0-9]{40}$/.test(sha)) fail(400,"需要四仓完整 SHA");
      results[p]=sha;
    }
    await Promise.all(plugins.map(async p=>{
      const r=await request("https://api.github.com/repos/"+repo(p)+"/git/ref/heads/test",{
        redirect:"manual",signal:AbortSignal.timeout(10000),headers:{"User-Agent":"Naloia-Dot",
          ...(env.GITHUB_TOKEN && {Authorization:"Bearer "+env.GITHUB_TOKEN})}
      });
      if(!r.ok) fail(502,repo(p)+" 无法核对分支");
      if((await r.json()).object.sha!==results[p]) fail(409,repo(p)+" 基线不匹配");
    }));
  }
  const done=op==="report";
  const result=await db.prepare(`UPDATE ai_jobs SET state=?,rev=rev+1,updated=unixepoch(),
    actor=?,lease=?,expires=?,sha=coalesce(json_extract(?,'$.'||plugin),''),
    report=json_object('mode','read-only','headChecked',?)
    WHERE ${scope} AND source=? AND rev=? AND ${paused}
    AND (?='claim' OR expires>unixepoch())`)
    .bind(next,"simulation-"+op,done?"":lease,done?0:now+3600,JSON.stringify(results),+done,batch,b.rev,op).run();
  if(result.meta.changes!==count) fail(409,"任务已变化");
  return describe();
}
