// The Worker reconstructs these fields from storage before accepting a Bug.
export function logRequirement(attachments) {
  const files = attachments.filter(a => a?.kind === "file" && a.size > 0 && !a.expired);
  if (files.some(a => a.diagnostic === true)) return { accepted: true, message: "已上传诊断日志。" };
  if (files.some(a => a.diagnosticStatus === "review")) {
    return { accepted: true, review: true, message: "已上传疑似诊断日志，可以提交。提交后由人工核实，暂不自动处理。" };
  }
  const hints = {
    archive: "无法核实压缩包内的诊断日志。请先解压，上传 diagnostics 下的 crash-session.json 或相关 JSONL 文件。",
    encoding: "诊断文件已上传，但无法读取编码。请重新导出或转为 UTF-8 文本后上传。",
    parse: "诊断文件已上传，但无法确认记录格式。请检查文件是否完整，重新导出故障时段的原始日志。",
    empty: "诊断文件内容为空，请复现问题后重新导出。",
    media: "图片、视频或文档不能代替诊断日志，请另传故障时段的日志。"
  };
  const issue = files.find(a => Object.hasOwn(hints, a.diagnosticStatus));
  const message = issue ? hints[issue.diagnosticStatus] : files.length
    ? "已上传的文件没有有效诊断记录。请复现后从插件导出日志，或上传对应的 iOS 崩溃报告。"
    : attachments.length ? hints.media : "Bug 反馈必须上传故障发生时的诊断日志。";
  return { accepted: false, message };
}
