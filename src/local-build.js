import { flows, repo, tags, versionIssue } from "./repair-github.js";
import { buildArtifactDownloadPath } from "./plugins.js";

// Deliberately separate from inspectBuild: no branch updates, merge flag or write credential.
export async function checkLocalBuild({ GITHUB_TOKEN }, plugin, input, earliest, fail) {
  const { base, sha, version } = input;
  const project = repo(plugin);
  const root = "https://github.com/" + project;
  const workflow = flows[plugin];
  async function get(path) {
    const res = await fetch("https://api.github.com/repos/" + project + "/" + path, {
      method: "GET", redirect: "manual", signal: AbortSignal.timeout(10000),
      headers: { "User-Agent": "Naloia-Local-Check", Accept: "application/vnd.github+json",
        ...(GITHUB_TOKEN && { Authorization: "Bearer " + GITHUB_TOKEN }) }
    });
    if (!res.ok) fail(409, "GitHub 暂无法核实 test、构建或产物，请核对后重试");
    return res.json();
  }
  async function head(branch) {
    const ref = await get("git/ref/heads/" + branch);
    if (ref.ref !== "refs/heads/" + branch || ref.object?.type !== "commit" || !/^[a-f0-9]{40}$/.test(ref.object.sha))
      fail(409, "无法确认分支提交");
    return ref.object.sha;
  }
  async function runFor(commit) {
    const data = await get("actions/workflows/" + workflow + "/runs?branch=test&event=push&head_sha=" + commit + "&per_page=10");
    const run = data.workflow_runs?.[0];
    if (!run || !Number.isSafeInteger(run.id) || run.id <= 0 || run.head_sha !== commit ||
        run.head_branch !== "test" || run.event !== "push" || run.path !== ".github/workflows/" + workflow ||
        run.repository?.full_name !== project || run.head_repository?.full_name !== project)
      fail(409, "缺少同仓库、同提交的 test 推送构建记录");
    return run;
  }

  const test = await head("test");
  if (input.action === "start") {
    if (test !== base) fail(409, "基线与当前 test 不一致");
    return {};
  }
  if (test !== sha) {
    const history = await get("compare/" + sha + "..." + test);
    if (history.status !== "ahead" || history.merge_base_commit?.sha !== sha)
      fail(409, "提交不在当前 test 历史中");
  }
  const main = await head("main");
  if (main === sha || !["ahead", "diverged"].includes((await get("compare/" + main + "..." + sha)).status))
    fail(409, "不能登记 main 上的提交");

  const diff = await get("compare/" + base + "..." + sha);
  if (diff.status !== "ahead" || diff.merge_base_commit?.sha !== base || !diff.commits?.length ||
      diff.commits.length !== diff.total_commits || diff.commits.at(-1).sha !== sha ||
      !diff.files?.length || diff.files.length >= 300 || diff.commits.some((c,i) =>
        c.parents?.length !== 1 || c.parents[0].sha !== (i ? diff.commits[i-1].sha : base)))
    fail(409, "无法核实完整的 test 基线和提交链");
  const issue = versionIssue(plugin, diff.files, version);
  if (issue) fail(409, issue);
  const run = await runFor(sha);
  if (!(Date.parse(run.created_at) >= earliest)) fail(409, "构建早于本次工单或修复登记");
  if (input.action === "backfill") {
    const previous = await runFor(base);
    if (!(Date.parse(previous.created_at) < Date.parse(run.created_at))) fail(409, "无法核实历史 test 基线");
  }
  const evidence = { log: root + "/actions/runs/" + run.id, runId: run.id, attempt: run.run_attempt,
    build: run.status === "completed" ? run.conclusion : "pending" };
  if (run.status !== "completed" || run.conclusion !== "success") {
    if (input.action === "backfill") fail(409, "补录仅接受已成功构建并出包的 test 提交");
    return { ...evidence, state: run.status === "completed" ? "local_failed" : "local_ci" };
  }

  const tag = tags[plugin]?.(version);
  if (tag) {
    const release = await get("releases/tags/" + tag);
    const ref = await get("git/ref/tags/" + tag);
    if (release.tag_name !== tag || release.prerelease !== true || release.draft !== false ||
        ref.ref !== "refs/tags/" + tag || ref.object?.type !== "commit" || ref.object.sha !== sha)
      fail(409, "预发布标签未指向本次 test 提交");
    const files = release.assets.filter(a => a.name.endsWith(".dylib"));
    const expected = plugin === "honggo" ? ["Honggo-" + version + ".dylib"] :
      ["arm64", "arm64e"].map(arch => plugin === "dye" ? tag + "_" + arch + ".dylib" :
        files.find(a => ["-", "_"].some(sep => a.name === ["FanqieX", version, arch].join(sep) + ".dylib"))?.name);
    if (files.length !== expected.length || expected.some(name => !files.some(a =>
        name && a.name === name && a.size > 0 && a.state === "uploaded" &&
        Date.parse(a.created_at) >= Date.parse(run.created_at) && Date.parse(a.created_at) <= Date.parse(run.updated_at))))
      fail(409, "缺少匹配本次构建、版本和架构的安装包");
    evidence.release = root + "/releases/tag/" + tag;
    evidence.packages = expected.map(name => root + "/releases/download/" + tag + "/" + name);
  } else {
    const { artifacts } = await get("actions/runs/" + run.id + "/artifacts");
    const asset = artifacts.find(a => !a.expired && a.size_in_bytes > 0 && Number.isSafeInteger(a.id) &&
      a.workflow_run?.id === run.id && a.workflow_run.head_sha === sha && a.workflow_run.head_branch === "test" &&
      ["WeChatStyle-" + version, "WeChatStyle-" + version + "-dylib"].includes(a.name));
    if (!GITHUB_TOKEN || !asset) fail(409, "缺少该次构建对应的可下载产物");
    evidence.packages = ["https://naloia.com" + buildArtifactDownloadPath(plugin,asset.id,asset.name + ".zip")];
  }
  if (await head("test") !== test) fail(409, "核验期间 test 已变化，请刷新重试");
  return { ...evidence, state: "local_ready" };
}
