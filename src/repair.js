import { localRepair } from "./local-repair.js";
import { dotSession, sessionLease } from "./dot-session.js";
import { simulate } from "./dot-simulation.js";
import { diagnosticAvailable, isAdminRequest, serializeFeedbackRow } from "./feedback.js";
import { ATTACHMENT_RETENTION_MS } from "../public/feedback-status.js";
import { inspectBuild, repo } from "./repair-github.js";

const policy={model:"gpt-6.3-astra",effort:"high",bumpVersion:true};
const clock = () => Math.floor(Date.now()/1000);
const random = () => crypto.randomUUID().replaceAll("-","");
const headers = {"cache-control":"private, no-store","x-content-type-options":"nosniff","referrer-policy":"no-referrer"};
const json = (body,status=200) => Response.json(body,{status,headers});
const fail = (status,error) => { throw json({error},status); };
const conflict = () => fail(409,"任务已变化或当前状态不允许该操作");
const all = async (db,sql,...args) => (await db.prepare(sql).bind(...args).all()).results;
const one = (db,sql,...args) => db.prepare(sql).bind(...args).first();
const settings = async db => {
  const cfg = await one(db,"SELECT * FROM ai_settings");
  return {...cfg,plugins:JSON.parse(cfg.plugins),paidApiLimit:0};
};
const enabled = (cfg,p) => cfg.enabled && cfg.plugins.includes(p);
const active = (f,j) => f && f.type==="bug" && repo(f.plugin_id) &&
  (["pending","confirmed","in_progress"].includes(serializeFeedbackRow(f).status) ||
    (j && JSON.parse(j.report).revertOf && serializeFeedbackRow(f).status==="ready_for_release"));
// Only the upload Worker can mark a diagnostic. Legacy or expired evidence stays
// available for manual review without rewriting the ticket or reading its files.
const hasLog = `julianday(created_at) > julianday('now') - ${ATTACHMENT_RETENTION_MS / 86400000}
  AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(attachments_json) THEN attachments_json ELSE '[]' END) a
    WHERE CASE WHEN a.type='object' THEN json_type(a.value,'$.diagnostic')='true'
      AND json_extract(a.value,'$.kind')='file' AND json_extract(a.value,'$.size')>0
      AND json_extract(a.value,'$.key') LIKE 'uploads/%' AND NOT coalesce(json_extract(a.value,'$.expired'),0) END)`;
const eligibleTicket = `EXISTS(SELECT 1 FROM feedback_items WHERE id=ai_jobs.ticket AND ${hasLog})`;
const requireLog = async (db,id) => {
  if (!await one(db,`SELECT id FROM feedback_items WHERE id=? AND ${hasLog}`,id))
    fail(409,"缺少可验证的诊断日志，请补传后再处理");
};
const usage = "SELECT count(*) FROM ai_audit WHERE ((state='analyzing' AND actor='claim') OR actor='local-start') AND at>=unixepoch('now','start of day')";
const safe = (s,n=600) => String(s??"").slice(0,n)
  .replace(/(?:https?:\/\/|www\.)[^\s]+|[\w.+-]+@[\w.-]+|@[a-z0-9_]+|\b(?:\d[ -]?){8,}\b|(?:\d{1,3}\.){3}\d{1,3}|[a-f0-9-]{30,}/gi,"[隐藏]")
  .replace(/(?:authorization|password|cookie|token|bearer|secret|api[_-]?key|账号|密码|手机号|微信号|邮箱)["'\s:=：]+[^\r\n]+/gi,"[隐藏]");
const summary = j => {
  const {lease,source,notified,sends,check_errors,...rest}=j;
  rest.actor=j.actor.split(":")[0];
  return {...rest,report:JSON.parse(j.report),repo:repo(j.plugin)};
};
function ticket(f,detail=false) {
  const item = serializeFeedbackRow(f);
  return {id:f.id,plugin:f.plugin_id,repo:repo(f.plugin_id),version:safe(f.plugin_version),title:safe(f.title),
    status:item.status,updated:f.updated_at,created:f.created_at,...(detail && {
      device:safe(f.device_env),description:safe(f.description,4000),
      history:item.history.map(e=>({at:e.at,status:e.status,note:safe(e.note)})),
      attachments:item.attachments.map(({kind,mime,size},index)=>({index,kind,mime,size}))
    })};
}
async function change(db,j,patch,actor,where="1",args=[]) {
  const fields = {...patch,actor,updated:clock()};
  if (patch.state==="review") Object.assign(fields,{notified:0,sends:0});
  const next=await one(db,`UPDATE ai_jobs SET ${Object.keys(fields).map(k=>k+"=?").join(",")},rev=rev+1
    WHERE id=? AND rev=? AND (${where}) RETURNING *`,...Object.values(fields),j.id,j.rev,...args);
  if (!next) conflict();
  return next;
}
async function enqueue(db,f,actor) {
  if (!active(f)) conflict();
  const duplicate = await one(db,`SELECT j.id,j.state FROM ai_jobs j JOIN feedback_items p ON p.id=j.ticket
    WHERE j.plugin=? AND p.id<>? AND p.plugin_version=? AND p.title=? AND p.description=?
    AND p.device_env=? AND j.state NOT IN ('failed','rejected') LIMIT 1`,f.plugin_id,f.id,f.plugin_version,f.title,f.description,f.device_env);
  const id=random().slice(0,20);
  await db.prepare(`INSERT INTO ai_jobs(id,ticket,plugin,source,actor,state,note) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(ticket) DO NOTHING`).bind(id,f.id,f.plugin_id,f.updated_at,actor,duplicate?"review":"queued",
      duplicate?"疑似重复，核对 "+duplicate.id+" · "+duplicate.state:"").run();
  return one(db,"SELECT * FROM ai_jobs WHERE ticket=?",f.id);
}
export async function scan(env,manual=false) {
  const db=env.DB, cfg=await settings(db);
  if (!cfg.enabled || !cfg.plugins.length || (!manual && cfg.last_scan+cfg.minutes*60>clock())) return 0;
  await db.prepare(`UPDATE ai_jobs SET state='review',rev=rev+1,media=0,notified=0,sends=0,decision='',
    updated=unixepoch(),actor='scan',note='工单已更新，请核对新增信息后重新分析'
    WHERE state IN ('queued','analyzing','repairing','failed','review') AND note<>'工单已更新，请核对新增信息后重新分析'
    AND plugin IN (SELECT value FROM json_each(?))
    AND EXISTS(SELECT 1 FROM feedback_items f WHERE f.id=ai_jobs.ticket AND f.updated_at<>ai_jobs.source)`)
    .bind(JSON.stringify(cfg.plugins)).run();
  const rows=await all(db,`SELECT f.* FROM feedback_items f LEFT JOIN ai_jobs j ON f.id=j.ticket
    WHERE f.type='bug' AND f.plugin_id IN (SELECT value FROM json_each(?)) AND j.id IS NULL
    AND coalesce(json_extract(f.review_json,'$.status'),f.status) IN ('pending','confirmed','planned','in_progress')
    AND ${hasLog} ORDER BY f.created_at LIMIT 20`,JSON.stringify(cfg.plugins));
  for(const f of rows) await enqueue(db,f,"scan");
  await db.prepare("UPDATE ai_settings SET last_scan=unixepoch()").run();
  return rows.length;
}
async function record(db,j,f,result) {
  const item=serializeFeedbackRow(f), report=JSON.parse(result.report);
  const now=new Date().toISOString(), status="ready_for_release";
  const note=`测试版 ${report.version} · ${report.plan}\n验证：${report.tests}\n${report.packages.join("\n")}`;
  const review=JSON.stringify({...JSON.parse(f.review_json),status,history:[...item.history,
    {at:now,status,note,priority:item.priority,deadline:item.deadline}]});
  await db.batch([
    db.prepare(`UPDATE ai_jobs SET state='fixed',note=?,report=?,actor='worker',updated=unixepoch(),rev=rev+1,source=?
      WHERE id=? AND rev=? AND EXISTS(SELECT 1 FROM feedback_items WHERE id=? AND updated_at=?)`)
      .bind(result.note,result.report,now,j.id,j.rev,f.id,j.source),
    db.prepare(`UPDATE feedback_items SET review_json=?,dev_note=?,dev_updated_at=?,updated_at=?
      WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM ai_jobs WHERE id=? AND source=? AND state='fixed')`)
      .bind(review,note,now,now,f.id,j.source,j.id,now)
  ]);
}
export async function maintain(env,request=fetch) {
  const db=env.DB, cfg=await settings(db);
  if (!cfg.enabled) return;
  await scan(env);
  const jobs=await all(db,`SELECT * FROM ai_jobs WHERE plugin IN (SELECT value FROM json_each(?))
    AND (state IN ('building','publishing') OR (state IN ('analyzing','repairing') AND expires<=unixepoch()))
    ORDER BY updated LIMIT 4`,JSON.stringify(cfg.plugins));
  for(const j of jobs) {
    const f=await one(db,"SELECT * FROM feedback_items WHERE id=?",j.ticket);
    let result;
    if (!active(f,j) || f.updated_at!==j.source) result={state:"review",note:"工单已变化，需重新核对",media:0};
    else if (j.state==="analyzing" || j.state==="repairing") result={state:j.runs>=3?"review":"queued",note:"领取超时"};
    else {
      try { result=await inspectBuild(env,j,request); }
      catch {
        if(j.check_errors<2) {
          await db.prepare("UPDATE ai_jobs SET check_errors=check_errors+1 WHERE id=? AND rev=?").bind(j.id,j.rev).run();
          continue;
        }
        result={state:"review",note:"GitHub 检查连续失败，请核对授权和分支"};
      }
    }
    if (!result) continue;
    if (result.state==="fixed") await record(db,j,f,result);
    else await change(db,j,{lease:"",expires:0,check_errors:0,...result},"worker");
  }
}
async function media(env,f,j,index) {
  if (!j?.media || f.updated_at!==j.source || Date.now()-Date.parse(f.created_at)>=ATTACHMENT_RETENTION_MS) fail(403,"附件未授权或已过期");
  const a=serializeFeedbackRow(f).attachments[index];
  if (!a || !/^uploads\/\d{4}-\d{2}\/[\w.-]+$/.test(a.key) || a.key.includes("..")) fail(404,"附件不存在");
  const obj=await env.FEEDBACK_BUCKET.get(a.key);
  if (!obj) fail(404,"附件不存在");
  if (a.kind==="file") {
    if (!/\.(ips|crash|log|txt|json)$/i.test(a.name) || obj.size>2000000) fail(415,"只支持 2 MB 内的文本日志");
    const lines=(await obj.text()).split(/\r?\n/).slice(0,10000);
    const signals=lines.map(l=>l.match(/^\s*(?:Exception Type:\s*EXC_[A-Z_]+|Thread \d+ Crashed:|(?:\d+\s+)?(?:DYe|Honggo|FanqieX|WeChatStyle|WCDuoStyle)\s+0x[\da-f]+(?:\s+[\w:+-]+)?|"(?:exception|faultingThread|bug_type)"\s*:\s*(?:\d+|"[\d]+"|\{[^}]{0,200}\}))/i)?.[0])
      .filter(Boolean).slice(0,200).map(l=>safe(l));
    return json({signals});
  }
  if (!/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm|quicktime))$/.test(a.mime)) fail(415,"格式不支持");
  return new Response(obj.body,{headers:{...headers,"content-type":a.mime,"content-security-policy":"sandbox; default-src 'none'"}});
}
async function authorized(value,expected) {
  if (!expected || typeof value!=="string" || !value || expected.length<32) return false;
  const hash=s=>crypto.subtle.digest("SHA-256",new TextEncoder().encode(s));
  const [a,b]=await Promise.all([hash(value),hash(expected)]);
  const right=new Uint8Array(b);
  return new Uint8Array(a).reduce((v,x,i)=>v|(x^right[i]),0)===0;
}
async function decide(db,j,b,actor) {
  if(j.state!=="review" || j.rev!==b.rev || j.sha!==b.sha || j.ticket!==b.ticket) conflict();
  if (!["approve","reject","reanalyze","modify"].includes(b.action)) fail(400,"审批操作无效");
  if (b.action==="modify" && !b.note?.trim()) fail(400,"请填写修改要求");
  const note=safe(b.note||b.action);
  const patch={decision:b.action,note,lease:"",expires:0};
  if (j.ticket.startsWith("simulation_")) patch.state="simulation_done";
  else if (b.action==="reject") patch.state="rejected";
  else {
    const f=await one(db,"SELECT * FROM feedback_items WHERE id=?",j.ticket);
    if (!active(f,j)) conflict();
    const {revertOf}=JSON.parse(j.report);
    const proceed=b.action==="approve" && j.sha && j.source===f.updated_at && JSON.parse(j.report).build==="success";
    if (proceed && (!JSON.parse(j.report).verified || !JSON.parse(j.report).reproduced)) fail(409,"请重新分析并补齐验证证据");
    Object.assign(patch,proceed ? {state:"building"} :
      {state:"queued",source:f.updated_at,media:j.source===f.updated_at?j.media:0,sha:"",base:"",branch:"",failures:0,report:JSON.stringify({revertOf})});
    if (!proceed) {
      await requireLog(db,f.id);
      patch.decision=b.action==="approve"?"resume":b.action;
    }
  }
  return change(db,j,patch,actor);
}
async function route(req,env) {
  const db=env.DB,url=new URL(req.url), post=req.method==="POST";
  const [area,op,id,sub,index]=url.pathname.slice(5).split("/");
  if (!post && req.method!=="GET") fail(405,"方法不可用");
  if (post && !req.headers.get("content-type")?.startsWith("application/json")) fail(415,"需要 JSON");
  const token=req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const admin=area==="ai-admin", bot=area==="ai-bot", dot=area==="dot";
  if (admin) {
    if (!await isAdminRequest(req,env) || (post && req.headers.get("origin")!==url.origin)) fail(403,"需要开发者身份");
  } else if (bot || token) {
    if (!await authorized(token,bot?env.AI_BOT_TOKEN:env.DOT_TOKEN)) fail(401,"未授权");
  }
  const b=post ? await req.json().catch(()=>null) : {};
  if (!b || typeof b!=="object" || Array.isArray(b) || JSON.stringify(b).length>12000) fail(400,"参数无效");
  let session,expires,paired;
  if(dot) {
    const auth=await dotSession(req,env,op,b,!!token,headers,fail);
    if(auth instanceof Response) return auth;
    ({session,expires,paired}=auth);
  }
  if (bot && op==="next" && post) {
    const job=await one(db,`UPDATE ai_jobs SET notified=unixepoch()+600,sends=sends+1 WHERE id=(
      SELECT id FROM ai_jobs WHERE state='review' AND notified<unixepoch() AND sends<3 ORDER BY updated LIMIT 1)
      RETURNING *`);
    if (!job) return json({job:null});
    const f=await one(db,"SELECT title FROM feedback_items WHERE id=?",job.ticket);
    return json({job:{...summary(job),title:safe(f?.title||"模拟审批 · 无生产写入")}});
  }
  if(bot && !["decision","ack"].includes(op)) fail(403,"范围受限");
  if(bot && post) {
    const j=await one(db,"SELECT * FROM ai_jobs WHERE id=?",id||"");
    if(!j || !/^\d+$/.test(b.admin||"") || j.rev!==b.rev) conflict();
    if(op==="ack"){
      await db.prepare("UPDATE ai_jobs SET notified=253402300799 WHERE id=? AND rev=?").bind(id,b.rev).run();
      return json({ok:true});
    }
    if (b.prefix!==(j.sha.slice(0,10)||"none")) conflict();
    await decide(db,j,{...b,ticket:j.ticket,sha:j.sha},"telegram:"+b.admin);
    return json({ok:true});
  }
  if(bot) fail(403,"范围受限");
  const cfg=await settings(db);
  if (!post && op==="status") return json({...cfg,policy,expires,paired,used:(await one(db,usage.replace("count(*)","count(*) AS n"))).n,canMerge:!!env.AI_TEST_TOKEN});
  if (admin && post && op==="settings") {
    if(typeof b.enabled!=="boolean" || !Array.isArray(b.plugins) || !b.plugins.every(p=>repo(p)) ||
       ![15,30,60,120,360,720,1440].includes(b.minutes) || !Number.isInteger(b.daily) || b.daily<0 || b.daily>50 ||
       b.rev!==cfg.rev) fail(400,"设置无效或已变化");
    const r=await db.prepare("UPDATE ai_settings SET enabled=?,plugins=?,minutes=?,daily=?,rev=rev+1 WHERE rev=?")
      .bind(+b.enabled,JSON.stringify([...new Set(b.plugins)]),b.minutes,b.daily,cfg.rev).run();
    if (!r.meta.changes) conflict();
    return json(await settings(db));
  }
  if (post && op==="scan") {
    if(dot) await db.prepare("UPDATE ai_settings SET last_dot=unixepoch()").run();
    return json({enabled:!!cfg.enabled,created:await scan(env,admin)});
  }
  if(dot && op==="simulations") {
    if(cfg.enabled) fail(423,"仅在自动修复关闭时允许模拟");
    if(post!==!!id || sub) fail(405,"方法不可用");
    return json(await simulate(env,id,b,session,fail));
  }
  if(dot && !cfg.enabled) fail(423,"自动修复已暂停");
  if(op==="local") {
    if(!dot || !session || !paired) fail(403,"本地同步仅限已配对浏览器。旧会话请重新配对");
    if(!post || !/^[a-f0-9]{20}$/.test(id) || url.pathname!=="/api/dot/local/"+id) fail(400,"任务路径无效");
    return json(await localRepair(env,id,b,{session,cfg,policy,fail,safe,usage,hasLog}));
  }
  const limit=Number(url.searchParams.get("limit")||20);
  if (!Number.isInteger(limit)||limit<1||limit>50) fail(400,"分页参数无效");
  const cursor=url.searchParams.get("cursor")||"";
  if(op==="tickets" && !id && !post) {
    const [time="",after=""]=cursor.split("|");
    const rows=await all(db,`SELECT * FROM feedback_items WHERE type='bug' AND plugin_id IN (SELECT value FROM json_each(?))
      AND (${admin ? "1" : hasLog}) AND (updated_at,id)>(?,?) ORDER BY updated_at,id LIMIT ?`,JSON.stringify(cfg.plugins),time,after,limit);
    return json({items:rows.map(f=>ticket(f)),cursor:rows.length?rows.at(-1).updated_at+"|"+rows.at(-1).id:cursor});
  }
  if(op==="tickets" && id) {
    if(admin && !post && sub==="original") {
      const original=await one(db,"SELECT * FROM feedback_items WHERE id=? AND type='bug'",id);
      if(original) return json({item:serializeFeedbackRow(original,"",true)});
      if(id.startsWith("simulation_")) {
        const demo=await one(db,"SELECT * FROM ai_jobs WHERE ticket=?",id);
        if(demo) return json({simulation:summary(demo)});
      }
      fail(404,"原工单已不存在");
    }
    const f=await one(db,"SELECT * FROM feedback_items WHERE id=? AND type='bug'",id);
    if(!f || (dot && !enabled(cfg,f.plugin_id))) fail(404,"未找到");
    if(dot || (post && sub==="enqueue")) await requireLog(db,id);
    const j=await one(db,"SELECT * FROM ai_jobs WHERE ticket=?",id);
    if(!post && sub==="media") return media(env,f,j,index);
    if(!post) return json({item:ticket(f,true),job:j?summary(j):null});
    if(sub==="enqueue" && enabled(cfg,f.plugin_id)) return json(summary(await enqueue(db,f,area)));
  }
  if(op==="jobs" && !id && !post) {
    const state=url.searchParams.get("state")||"";
    const rows=await all(db,`SELECT * FROM ai_jobs WHERE (?='' OR state=?) AND id>? AND
      (? OR plugin IN (SELECT value FROM json_each(?))) AND ticket NOT LIKE 'simulation_%'
      AND (${admin ? "1" : eligibleTicket}) ORDER BY id LIMIT ?`,
      state,state,cursor,+admin,JSON.stringify(cfg.plugins),limit);
    const items=rows.map(summary);
    if(session) for(const [i,j] of rows.entries()) {
      if(j.lease && j.expires>clock()) items[i].mine=await authorized(j.lease,await sessionLease(env,session,j.id,j.runs));
    }
    return json({items,cursor:rows.at(-1)?.id||cursor});
  }
  if(op!=="jobs" || !id) fail(404,"未找到");
  const j=await one(db,"SELECT * FROM ai_jobs WHERE id=?",id);
  if(!j || (dot && (!enabled(cfg,j.plugin) || j.ticket.startsWith("simulation_")))) fail(404,"未找到");
  if(dot) await requireLog(db,j.ticket);
  if(!post) {
    const events=await all(db,"SELECT * FROM ai_audit WHERE job=? AND seq>? ORDER BY seq LIMIT ?",id,Number(cursor)||0,limit);
    return json({job:summary(j),events:events.map(e=>({...e,actor:e.actor.split(":")[0],report:JSON.parse(e.report)})),cursor:events.at(-1)?.seq||cursor});
  }
  if(j.rev!==b.rev) conflict();
  const f=await one(db,"SELECT * FROM feedback_items WHERE id=?",j.ticket);
  if(admin) {
    if(sub==="decision") return json(summary(await decide(db,j,b,"admin")));
    if(sub==="media" && typeof b.allow==="boolean" && f?.updated_at===j.source && !["building","publishing"].includes(j.state))
      return json(summary(await change(db,j,{media:+b.allow},"admin")));
    if(sub==="retry" && j.state==="failed" && active(f,j)) {
      await requireLog(db,f.id);
      return json(summary(await change(db,j,
        {state:"queued",source:f.updated_at,media:0,failures:0,decision:"",note:"人工重试"},"admin")));
    }
    if(sub==="rollback" && j.state==="fixed") return json(summary(await change(db,j,
      {state:"review",decision:"",note:"请生成独立 revert 提交并重新验证",report:JSON.stringify({...JSON.parse(j.report),revertOf:j.sha,build:""})},"admin")));
    fail(403,"操作受限");
  }
  if(!active(f,j) || j.source!==f.updated_at) conflict();
  if ((sub==="claim" || sub==="dispatch") && !await diagnosticAvailable(env.FEEDBACK_BUCKET,f))
    fail(409,"诊断日志已失效，请补传后再处理");
  if(sub==="claim" && j.state==="queued") {
    const lease=session ? await sessionLease(env,session,j.id,j.runs+1) : random();
    const next=await change(db,j,{state:"analyzing",lease,expires:clock()+3600,runs:j.runs+1,branch:"ai/"+j.id+"-"+(j.runs+1),
      sha:"",base:"",decision:""},"claim",`(${usage})<(SELECT daily FROM ai_settings WHERE enabled=1 AND rev=?) AND EXISTS(SELECT 1 FROM feedback_items WHERE id=? AND updated_at=? AND ${hasLog})`,[cfg.rev,j.ticket,j.source]);
    return json({job:summary(next),policy,...(session ? {} : {lease})});
  }
  if(!["analyzing","repairing"].includes(j.state) || j.expires<=clock() || !await authorized(session ? await sessionLease(env,session,j.id,j.runs) : b.lease,j.lease)) conflict();
  const current=`expires>unixepoch() AND EXISTS(SELECT 1 FROM ai_settings WHERE enabled=1 AND rev=?) AND EXISTS(SELECT 1 FROM feedback_items WHERE id=? AND updated_at=? AND ${hasLog})`;
  const params=[cfg.rev,j.ticket,j.source];
  if(sub==="progress" || sub==="dispatch") {
    const report=JSON.parse(j.report);
    if(sub==="dispatch") {
      if(report.run===j.runs || typeof b.thread!=="string" || !/^[a-zA-Z0-9_-]{8,100}$/.test(b.thread)) fail(409,"需要本次 Codex 线程 ID");
      if(b.model!==policy.model || b.effort!==policy.effort) fail(400,"仅允许 GPT-6.3 Astra 高推理");
      Object.assign(report,{thread:b.thread,run:j.runs,...policy});
    }
    return json(summary(await change(db,j,{state:"repairing",note:safe(b.note),expires:clock()+3600,
      report:JSON.stringify(report)},"dot",current,params)));
  }
  if(sub==="report") {
    if (!["build","review","failed"].includes(b.action)) fail(400,"结果类别无效");
    const previous=JSON.parse(j.report);
    const dispatched=previous.run===j.runs && previous.model===policy.model && previous.effort===policy.effort;
    if(b.action==="build" && !dispatched) fail(409,"请先登记指定模型的 Codex 线程");
    const report={revertOf:previous.revertOf,...(dispatched && {thread:previous.thread,...policy}),cause:safe(b.cause),plan:safe(b.plan),tests:safe(b.tests),risk:safe(b.risk,100),
      reproduced:b.reproduced===true,verified:b.verified===true,version:safe(b.version,40)};
    const commit=/^[0-9a-f]{40}$/;
    const hasCode=commit.test(b.sha) && commit.test(b.base) && /^\d+\.\d+\.\d+$/.test(report.version);
    if(b.action==="build" && !hasCode) fail(400,"需要版本号、基线和提交 SHA");
    const state=b.action==="failed" && j.runs<3 ? "failed" : b.action==="build"?"building":"review";
    const patch={state,note:safe(b.note),report:JSON.stringify(report),sha:hasCode?b.sha:"",base:hasCode?b.base:"",lease:"",expires:0};
    return json(summary(await change(db,j,patch,"dot",current,params)));
  }
  fail(404,"未找到");
}
export async function repairApi(req,env) {
  try { return await route(req,env); }
  catch (e) { return e instanceof Response ? e : json({error:"服务暂不可用"},503); }
}
