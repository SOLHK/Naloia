import { sessionLease } from "./dot-session.js";
import { diagnosticAvailable, serializeFeedbackRow } from "./feedback.js";
import { repo } from "./repair-github.js";
import { checkLocalBuild } from "./local-build.js";

const commit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value) && !/^0+$/.test(value);
const identifier = value => typeof value === "string" && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const notes = {
  start: "已开始本地修复", progress: "本地验证中", local_ci: "test 构建中",
  local_failed: "test 构建未通过", local_ready: "测试版已出，待真机验收"
};

// decide() records an approved return to the queue as "resume". The audit
// trigger saves the prior report even though the queue row has been reset.
// A third failed attempt also becomes "review", so it is not provable here.
async function approvedRequeue(db, job, input) {
  if (job.decision !== "resume" || job.runs < 1 || job.runs >= 3 || job.check_errors ||
      input.ownerRef === input.thread) return null;
  const { results } = await db.prepare(
    "SELECT rev,actor,state,sha,note,report,at FROM ai_audit WHERE job=? ORDER BY seq"
  ).bind(job.id).all();
  if (results.length !== job.rev) return null;
  let last, approval, claims = 0;
  for (const event of results) {
    const { state, actor, rev } = event;
    if (rev !== (last?.rev || 0) + 1 || event.sha) return null;
    let report;
    try { report = JSON.parse(event.report); } catch { return null; }
    if (!report || typeof report !== "object" || Array.isArray(report) || report.revertOf ||
        report.build || report.packages || report.sha || report.source || report.log ||
        report.thread === input.thread || report.thread === input.ownerRef) return null;
    // Attachment permission changes increment the revision without a new decision.
    const permissionOnly = state === last?.state && actor === "admin" &&
      event.note === last.note && event.report === last.report;
    const initial = rev === 1 && state === "queued" && ["scan","dot","ai-admin"].includes(actor);
    const cloudUpdate = actor === "dot" && ["analyzing","repairing"].includes(last?.state) &&
      ["repairing","review"].includes(state);
    if (state === "analyzing" && actor === "claim" && last?.state === "queued") {
      claims++;
      approval = null;
    } else if (state === "queued" && last?.state === "review" &&
        (actor === "admin" || /^telegram:\d+$/.test(actor)) && !Object.keys(report).length) {
      if (!Number.isSafeInteger(event.at) || event.at <= 0) return null;
      approval = { rev, at:event.at };
    } else if (!initial && !permissionOnly && !cloudUpdate) return null;
    last = event;
  }
  return approval && claims === job.runs && last.actor === job.actor && last.note === job.note &&
    last.report === job.report && last.state === job.state ? approval : null;
}

export async function localRepair(env, id, b, { session, cfg, policy, fail, safe, usage, hasLog }) {
  const db = env.DB;
  const { action, ticket, plugin, rev, thread, model, effort, tier, base, ownerRef } = b;
  const start = action === "start", backfill = action === "backfill";
  const result = backfill || action === "sync";
  const fields = ["action","ticket","plugin","rev","thread","model","effort","tier","base","ownerRef","confirmed",
    ...(result ? ["sha","version","tests","plan"] : action === "progress" ? ["note"] : [])];
  if ((!start && !result && action !== "progress") || Object.keys(b).some(k => !fields.includes(k)) ||
      !identifier(thread) || !identifier(ownerRef) || b.confirmed !== true || model !== policy.model ||
      effort !== policy.effort || tier !== "standard" || !commit(base) || !Number.isSafeInteger(rev) ||
      typeof ticket !== "string" || !ticket.startsWith("bug_") || !cfg.plugins.includes(plugin) || !repo(plugin))
    fail(400, "请核对实际本地线程、模型档位、授权记录与工单");
  const j = await db.prepare("SELECT * FROM ai_jobs WHERE id=? AND ticket=? AND plugin=? AND rev=?")
    .bind(id,ticket,plugin,rev).first();
  const f = await db.prepare("SELECT * FROM feedback_items WHERE id=? AND type='bug' AND plugin_id=?").bind(ticket,plugin).first();
  if (!j || !f || j.source !== f.updated_at || j.failures || (j.decision && !backfill)) fail(409, "工单或修订已变化");
  const item = serializeFeedbackRow(f);
  if (!["pending","confirmed","in_progress"].includes(item.status)) fail(409, "工单状态不允许同步");
  const previous = JSON.parse(j.report);
  const lease = await sessionLease(env, session, id, start ? 1 : j.runs);
  const identity = { source:"local", thread, model, effort, tier, ownerRef, base };
  let approval;
  if (start || backfill) {
    if (j.state !== "queued" || j.lease || j.expires || j.branch || j.base || j.sha || Object.keys(previous).length)
      fail(409,"任务正在处理或已有修复记录，不能登记");
    if (j.runs || j.decision) {
      approval = backfill && await approvedRequeue(db,j,b);
      if (!approval) fail(409,"只能补录审计可证的无代码复核、经所有者批准重新排队的任务");
    }
  } else if (!["local_work","local_ci","local_failed"].includes(j.state) || j.lease !== lease ||
      j.expires <= Date.now()/1000 || Object.keys(identity).some(k => previous[k] !== identity[k])) {
    fail(409, "会话、租约、基线或本地线程不匹配");
  }
  if (!backfill && !await diagnosticAvailable(env.FEEDBACK_BUCKET,f)) fail(409,"缺少有效诊断日志");
  const detail = s => typeof s === "string" && s.trim().length >= 4 && s.length <= 600;
  if (result && (!commit(b.sha) || base === b.sha || typeof b.version !== "string" ||
      !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(b.version) || !detail(b.tests) || !detail(b.plan)))
    fail(400,"请填写完整提交 SHA、三段版本、改动与实际验证情况");
  if (action === "progress" && (j.state !== "local_work" || !detail(b.note) || previous.progress === safe(b.note.trim())))
    fail(409,"请填写新的本地进度");

  const evidence = action === "progress" ? {} : await checkLocalBuild(env, plugin, b,
    Math.max(Date.parse(backfill ? f.created_at : previous.startedAt), (approval?.at || 0)*1000), fail);
  const state = evidence.state || "local_work";
  if (result && j.sha === b.sha && j.state === state && previous.attempt === evidence.attempt)
    fail(409,"该构建结果已登记");
  const done = state === "local_ready";
  const now = new Date(Math.max(Date.now(), Date.parse(f.updated_at)+1)).toISOString();
  const report = { ...identity, event:crypto.randomUUID(), backfill,
    ...(approval && {approvalRev:approval.rev}),
    ...(!backfill && {startedAt:start ? now : previous.startedAt}),
    ...(action === "progress" && {progress:safe(b.note.trim())}),
    ...(result && { ...evidence, version:b.version, tests:safe(b.tests), plan:safe(b.plan), deviceAccepted:false }) };
  const note = "本地 Codex" + (backfill ? "（补录）" : "") + " · " + notes[evidence.state || action] +
    (result ? " · " + b.version + " · " + b.sha.slice(0,10) : "");
  const message = [note,report.progress,report.plan,report.tests && "本地验证记录：" + report.tests,
    report.log,report.release,...(report.packages || [])].filter(Boolean).join("\n");
  const status = done ? "ready_for_release" : "in_progress";
  const review = JSON.stringify({ ...JSON.parse(f.review_json), status,
    history:[...item.history,{ at:now,status,localState:state,note:message,priority:item.priority,deadline:item.deadline }] });
  // D1 batch serializes the revision check, audit trigger and user-visible change.
  // The per-event nonce prevents a losing concurrent request updating feedback.
  const updated = await db.batch([
    db.prepare(`UPDATE ai_jobs SET state=?,actor=?,source=?,note=?,report=?,base=?,sha=?,branch='test',
      runs=runs+?,lease=?,expires=CASE WHEN ? THEN 0 ELSE unixepoch()+3600 END,updated=unixepoch(),rev=rev+1
      WHERE id=? AND rev=? AND ticket=? AND plugin=? AND source=? AND state=?
      AND decision=? AND runs=? AND failures=0 AND lease=? AND expires=?
      AND sha=? AND base=? AND branch=? AND report=?
      AND (? OR expires>unixepoch())
      AND (? OR NOT EXISTS(SELECT 1 FROM ai_jobs WHERE id<>? AND json_extract(report,'$.ownerRef')=?))
      AND EXISTS(SELECT 1 FROM dot_sessions WHERE fingerprint=? AND state='active' AND expires>unixepoch())
      AND EXISTS(SELECT 1 FROM ai_settings WHERE enabled=1 AND rev=? AND ? IN (SELECT value FROM json_each(plugins))
        AND (? OR (${usage})<daily))
      AND EXISTS(SELECT 1 FROM feedback_items WHERE id=? AND updated_at=? AND type='bug' AND plugin_id=?
        AND (? OR (${hasLog})))
      AND NOT EXISTS(SELECT 1 FROM ai_jobs WHERE id<>? AND (json_extract(report,'$.thread')=? OR (sha<>'' AND sha=?)))`)
      .bind(state,"local-"+action,now,note,JSON.stringify(report),base,b.sha||"",+start,done?"":lease,+done,
        id,rev,ticket,plugin,f.updated_at,j.state,j.decision,j.runs,j.lease,j.expires,j.sha,j.base,j.branch,j.report,
        +(start||backfill),+!approval,id,ownerRef,session,cfg.rev,plugin,+!start,
        ticket,f.updated_at,plugin,+backfill,id,thread,b.sha||""),
    db.prepare(`UPDATE feedback_items SET review_json=?,dev_note=?,dev_updated_at=?,updated_at=?
      WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM ai_jobs WHERE id=? AND ticket=? AND rev=?
        AND json_extract(report,'$.event')=?)`)
      .bind(review,message,now,now,ticket,f.updated_at,id,ticket,rev+1,report.event)
  ]);
  if (!updated.every(r => r.meta.changes > 0)) fail(409,"状态已变化、额度不足或线程和提交已关联其他任务");
  return { ticket, id, rev:rev+1, state, note, report };
}
