// Only inspect a bounded UTF-8 sample during upload. Never store or return the sample.
export function isDiagnosticLog({ kind, ext }, buffer) {
  if (kind !== "file" || !["log", "txt", "json", "ips", "crash"].includes(ext)) return false;
  const sample = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 128 * 1024));
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: sample.length < buffer.byteLength });
  } catch {
    return false;
  }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]|^\s*<(?:!doctype|html|svg)/i.test(text)) return false;

  // iOS crash reports include plain text and newline-delimited JSON (.ips).
  if (/^(?:Exception Type:\s*EXC_[A-Z_]+|Thread \d+ Crashed:|Termination Reason:\s*Namespace )/mi.test(text)) return true;
  if (/^\s*[\[{]/.test(text) && (
    /"bug_type"\s*:\s*"?\d+/.test(text) && /"(?:incident_id|timestamp|app_name|os_version)"\s*:/.test(text) ||
    /"(?:exception|faultingThread)"\s*:/.test(text) && /"(?:threads|procName|incident)"\s*:/.test(text) ||
    /"(?:time|timestamp|level|severity)"\s*:/i.test(text) && /"(?:message|msg|event)"\s*:\s*"\S/i.test(text)
  )) return true;

  let entries = 0;
  for (const line of text.split(/\r?\n/)) {
    const timed = /^\s*\[?(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d[.,\dZ+:\]-]*\s+\S/.test(line);
    const tagged = /^\s*(?:\[[^\]]{1,64}\]\s*){0,2}\[?(?:trace|debug|info|warn(?:ing)?|error|fatal|DYe|Honggo|FanqieX|WeChatStyle|WCDuoStyle)\b[\]: -]+\S/i.test(line);
    if (timed && /\b(?:trace|debug|info|warn(?:ing)?|error|fatal|DYe|Honggo|FanqieX|WeChatStyle|WCDuoStyle)\b/i.test(line)) return true;
    if ((timed || tagged) && ++entries >= 2) return true;
  }
  return false;
}
