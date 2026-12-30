import { PLUGINS, buildArtifactDownloadPath } from "./plugins.js";

export const flows = { dye:"build.yml", fanqiex:"verify.yml", honggo:"ios.yml", wechatstyle:"build-dylib.yml" };
export const repo = plugin => PLUGINS.find(p => p.id === plugin)?.repo;
export const tags = {dye:v=>"Dye_"+v, honggo:v=>"test-v"+v, fanqiex:v=>"v"+v+"-test"};

export async function inspectBuild(env, job, request = fetch) {
  const project = repo(job.plugin);
  const root = "https://github.com/" + project;
  const report = JSON.parse(job.report);
  const published = job.state === "publishing";
  const branch = published ? "test" : job.branch;
  const sha = job.sha;
  async function git(path, write = false) {
    const token = write ? env.AI_TEST_TOKEN : env.GITHUB_TOKEN;
    const r = await request("https://api.github.com/repos/"+project+"/"+path, {
      method: write ? "PATCH" : "GET", redirect:"manual", signal:AbortSignal.timeout(10000),
      headers:{"User-Agent":"Naloia-Repair", Accept:"application/vnd.github+json",
        ...(token && {Authorization:"Bearer "+token})},
      ...(write && {body:JSON.stringify({sha,force:false})})
    });
    if (!r.ok) throw Error("GitHub "+r.status);
    return r.json();
  }
  const review = reason => ({state:"review",note:reason,report:JSON.stringify(report),decision:""});
  const test = (await git("git/ref/heads/test")).object.sha;
  if (!published && test === sha) return {state:"publishing",note:"test 已快进，等待安装包"};
  if (test !== (published ? sha : job.base)) return review("test 已更新，需重新分析");
  if (!published && (await git("git/ref/heads/"+branch)).object.sha !== sha) return review("修复分支已变化");
  const runs = await git(`actions/workflows/${flows[job.plugin]}/runs?branch=${encodeURIComponent(branch)}&event=push&head_sha=${sha}&per_page=10`);
  const run = runs.workflow_runs.find(r => r.head_sha===sha && r.head_branch===branch && r.event==="push" &&
    r.path===".github/workflows/"+flows[job.plugin] && r.head_repository?.full_name===project);
  if (!run || run.status!=="completed") {
    return Date.now()/1000-job.updated>3600 ? review("未在一小时内取得构建结果") : null;
  }
  report.log = root+"/actions/runs/"+run.id;
  report.build = run.conclusion;
  if (run.conclusion!=="success") {
    const failures = job.failures+1;
    return {...review(published ? "test 构建失败，需检查已合并版本" : "构建失败 "+failures+"/3"),
      failures, state:published || failures>=3 ? "review" : "queued"};
  }
  const version = report.version;
  const tag = tags[job.plugin]?.(version);
  if (published) {
    if (tag) {
      const release = await git("releases/tags/"+tag);
      const ref = await git("git/ref/tags/"+tag);
      const assets = release.assets.filter(a=>a.name.endsWith(".dylib") && a.size>0 && a.state==="uploaded");
      if (!release.prerelease || release.draft || ref.object.sha!==sha ||
          assets.length !== (job.plugin==="honggo" ? 1 : 2)) return review("预发布附件与 SHA 不匹配");
      report.packages = assets.map(a=>root+"/releases/download/"+tag+"/"+encodeURIComponent(a.name));
    } else {
      const artifacts = await git("actions/runs/"+run.id+"/artifacts");
      const a = artifacts.artifacts.find(a=>!a.expired && a.size_in_bytes>0 && a.name==="WeChatStyle-"+version);
      if (!a || !env.GITHUB_TOKEN) return review("缺少可下载的对应版本产物");
      report.packages = ["https://naloia.com"+buildArtifactDownloadPath(job.plugin,a.id,a.name+".zip")];
    }
    return {state:"fixed",report:JSON.stringify(report),note:"test 构建和产物身份已核对"};
  }
  const diff = await git("compare/"+job.base+"..."+sha);
  if (diff.status!=="ahead" || diff.merge_base_commit.sha!==job.base || diff.total_commits>10 ||
      !diff.files?.length || diff.files.length>=300 || diff.commits.at(-1)?.sha!==sha) return review("无法核对完整变更");
  // Reject executable infrastructure changes even if an approval exists. Version-only changes are checked line by line.
  const files = diff.files;
  const versionOnly = f => /^\.github\/workflows\/(verify|xcode27|build-dylib)\.yml$/.test(f.filename) &&
    f.status==="modified" && f.patch && f.patch.split("\n").filter(l=>/^[+-]/.test(l)).every(l=>/\d+\.\d+\.\d+/.test(l)) &&
    JSON.stringify(f.patch.split("\n").filter(l=>l.startsWith("+")).map(l=>l.slice(1).replaceAll(version,"VERSION")))===
    JSON.stringify(f.patch.split("\n").filter(l=>l.startsWith("-")).map(l=>l.slice(1).replace(/\b\d+\.\d+\.\d+\b/g,"VERSION")));
  if (files.some(f=>!f.patch || f.previous_filename || (/^(\.|scripts\/|tools\/|Makefile)/.test(f.filename) && !versionOnly(f)))) {
    return review("构建基础设施或不可审查的文件需要人工处理");
  }
  if (diff.commits.some(c=>/\[full-ci\]|\[skip ci\]|\[ci skip\]/i.test(c.commit.message))) return review("禁止改变 CI 模式");
  if (!report.verified || !report.reproduced || !report.cause || !report.tests || !report.plan)
    return review("缺少复现、根因或验证证据");
  const issue=versionIssue(job.plugin,files,version);
  if(issue) return review(issue);
  const risky = report.revertOf || job.failures>=3 || report.risk!=="low" || files.length>8 ||
    files.reduce((s,f)=>s+f.changes,0)>240 || files.some(f=>/auth|permission|privilege|credential|security|login|password|migrat|sqlite|keychain|entitlement|权限|鉴权|数据库/i.test(f.filename+"\n"+f.patch)) ||
    !files.some(f=>f.filename.startsWith("tests/"));
  if (risky && job.decision!=="approve") return review("风险、变更范围或回归用例需人工确认");
  if (!env.AI_TEST_TOKEN) return review("未配置 test 写权限");
  const fresh = await env.DB.prepare(`SELECT 1 FROM ai_jobs j JOIN feedback_items f ON f.id=j.ticket, ai_settings s
    WHERE j.id=? AND j.rev=? AND j.state='building' AND f.updated_at=j.source AND s.enabled=1
    AND j.plugin IN (SELECT value FROM json_each(s.plugins))`).bind(job.id,job.rev).first();
  if (!fresh) return review("工单或权限已变化");
  const moved = await git("git/refs/heads/test",true);
  if (moved.object.sha!==sha) throw Error("unexpected ref");
  return {state:"publishing",report:JSON.stringify(report),note:"已快进 test，等待同一 SHA 安装包"};
}

export function versionIssue(plugin,files,version) {
  const identity={dye:"control",wechatstyle:"control",honggo:"src/HonggoVersion.h",fanqiex:"VERSION"}[plugin];
  const versionFile=files.find(f=>f.filename===identity);
  const pattern={
    dye:/^Version:\s*(\d+\.\d+\.\d+)$/,
    wechatstyle:/^Version:\s*(\d+\.\d+\.\d+)$/,
    honggo:/^#define\s+HG_PLUGIN_VERSION\s+@"(\d+\.\d+\.\d+)"$/,
    fanqiex:/^(\d+\.\d+\.\d+)$/
  }[plugin];
  const versions=prefix=>(versionFile?.patch||"").split("\n").filter(l=>l.startsWith(prefix))
    .map(l=>l.slice(1).trim().match(pattern)?.[1]).filter(Boolean);
  const old=versions("-"), added=versions("+");
  if(old.length!==1 || added.length!==1 || added[0]!==version || !/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version))
    return "需核对版本文件中的新旧版本";
  const before=old[0].split(".").map(Number), after=version.split(".").map(Number);
  const index=after.findIndex((n,i)=>n!==before[i]);
  if(index<0 || after[index]<before[index] || (plugin==="honggo" && (after[1]>9 || after[2]>9)))
    return "版本必须递增，Honggo 须逢十进位";
}
