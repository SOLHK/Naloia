// Samples never leave the upload Worker. Only "verified" qualifies for automation.
const LIMIT = 256 * 1024;
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const timestamp = value => Number.isFinite(value) ? value >= 100000000 && value < 1e16 :
  nonempty(value) && /^(?:\d{9,16}(?:\.\d+)?|(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d.*)$/.test(value);
const level = /^(?:trace|debug|info|warn(?:ing)?|error|fatal)$/i;

function record(row) {
  if (!row || typeof row !== "object") return false;
  const time = timestamp(row.timestamp ?? row.time ?? row.ts);
  const severity = row.level ?? row.severity;
  if ((time || (nonempty(severity) && level.test(severity))) &&
      [row.event, row.message, row.msg].some(nonempty)) return true;
  // Apple Analytics Data (.ips) can have a one-line JSON header and a separate body.
  if ((Number.isInteger(row.bug_type) || nonempty(row.bug_type)) && /^\d{2,4}$/.test(row.bug_type) &&
      (nonempty(row.incident_id) || (nonempty(row.timestamp) && /^\d{4}-\d\d-\d\d/.test(row.timestamp)))) return true;
  if ((row.exception || Number.isInteger(row.faultingThread)) && Array.isArray(row.threads) && row.threads.length) return true;
  // DYe network, hitches, frame traces and retained sessions.
  if (time && ((nonempty(row.method) && nonempty(row.category) && Number.isFinite(row.status)) ||
      (["main_thread_stall", "vsync_hitch"].includes(row.kind) && nonempty(row.tier)) ||
      (Number.isFinite(row.seq) && Number.isFinite(row.dtMs) && Number.isFinite(row.mediaTs)))) return true;
  if (nonempty(row.sessionID) && timestamp(row.capturedAt) && Number.isFinite(row.stallDelayMs) &&
      Array.isArray(row.mainThreadBacktrace)) return true;
  if (typeof row.schemaVersion !== "string") return false;
  if (/^dykiller\.debug-session\.v\d+$/.test(row.schemaVersion)) {
    return nonempty(row.journalStatus) && (nonempty(row.currentSession?.sessionID) ||
      (Array.isArray(row.previousSessions) && row.previousSessions.some(s => nonempty(s?.sessionID))));
  }
  return /^dykiller\.previous-session-diagnostics\.v\d+$/.test(row.schemaVersion) &&
    Array.isArray(row.sessions) && row.sessions.some(s => nonempty(s?.sessionID));
}

function structured(text) {
  try {
    const root = JSON.parse(text);
    if (!root || typeof root !== "object") return "invalid";
    // Honggo streams events after the snapshot. FanqieX stores entries in a hub.
    if (record(root) || [root, root.events, root.entries, root.logs].some(rows =>
      Array.isArray(rows) && rows.some(record))) return "verified";
    if (nonempty(root.sessionId) && timestamp(root.startedAt) && Array.isArray(root.stages) &&
        root.stages.some(s => nonempty(s?.stage) && timestamp(s.time))) return "verified";
    if (nonempty(root.pluginVersion) && root.recordCount > 0 && Array.isArray(root.entries) &&
        root.entries.some(e => timestamp(e?.timestamp) && Number.isInteger(e.sequence))) return "verified";
    if ((root.plugin === "Honggo" && root.schema && Array.isArray(root.sessions) &&
        root.sessions.some(s => nonempty(s?.session) && timestamp(s.startedAt))) ||
        (root.diagnosticsHub?.hubVersion && root.recordCount > 0 && Array.isArray(root.entries) && root.entries.some(e => timestamp(e?.timestamp))) ||
        (root.totalRequests > 0 && Number.isInteger(root.retainedRequests) && root.byCategory) ||
        (root.retainedEvents > 0 && Number.isFinite(root.mainThreadFreezeOver250ms)) ||
        (Array.isArray(root) && root.some(s => s?.mainThreadBacktrace?.length && nonempty(s.sessionID))) ||
        (root.exception && nonempty(root.procName) && nonempty(root.incident))) return "review";
    return "invalid";
  } catch {
    return "parse";
  }
}

function classifyText(text, partial) {
  if (!text.trim()) return "empty";
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]|^\s*<(?:!doctype|html|svg|script)/i.test(text)) return "invalid";
  const json = /^\s*[\[{]/.test(text) && !/^\s*\[(?:\d{2,4}[-/:]|[a-z])/i.test(text);
  const parsed = json && !partial ? structured(text) : "parse";
  if (parsed === "verified" || parsed === "review") return parsed;
  const lines = text.split(/[\r\n]+/, 4000);
  if (json || partial) {
    // Apple headers may precede a pretty-printed body. Malformed JSONL is review only.
    const rows = lines.filter(l => l.trim()).slice(0, 128);
    if (parsed === "parse" && /^\s*\{.+\}\s*$/.test(rows[0])) {
      const results = rows.map(line => structured(line));
      if (results.includes("verified")) {
        if (results.includes("parse") && !(results[0] === "verified" && /"bug_type"\s*:/.test(rows[0]))) return "review";
        return "verified";
      }
    }
    // Unrecognized legacy layouts and incomplete records need human inspection.
    if (/"(?:time|timestamp|ts|date|startedAt|capturedAt)"\s*:\s*"?(?:\d{9,}|\d{4}[-/]\d\d[-/]\d\d)/i.test(text) &&
        /"(?:event|msg|message|action|category|stackTrace|sessionId|exception|stage)"\s*:\s*"[^"\s]/i.test(text)) return "review";
    if (/"(?:faultingThread|exception|bug_type)"\s*:\s*(?:"?\d+|\{)/.test(text) &&
        /"(?:threads|procName|incident|os_version|app_name)"\s*:\s*(?:"[^"\s]|\[\s*\{)/.test(text)) return "review";
    if (json) return parsed;
  }

  if (/^(?:Exception Type:\s*EXC_[A-Z_]+|Thread \d+ Crashed:|Termination Reason:\s*Namespace )/mi.test(text)) return "verified";
  const wechat = /^WeChatStyle \S+/m.test(text) && /^WeChat \S+/m.test(text);
  let timed = 0, tagged = 0;
  for (const line of lines) {
    if (/^\s*\[?(?:\d{4}[-/]\d\d[-/]\d\d[T ])?\d\d:\d\d:\d\d(?:[.,]\d+)?(?:Z| ?[+-]\d\d:?\d\d)?\]?\s+\S/.test(line)) {
      if (wechat || /\b(?:trace|debug|info|warn(?:ing)?|error|fatal|DYe|Honggo|FanqieX|WeChatStyle|WCDuoStyle)\b[\]: -]+\S/i.test(line)) return "verified";
      if (/\b[\w.-]{2,64}=\S/.test(line)) return "review";
      timed++;
    }
    if (/^\s*\[?(?:trace|debug|info|warn(?:ing)?|error|fatal)\b[\]: -]+\S/i.test(line) && ++tagged >= 2) return "verified";
  }
  return timed >= 2 || (timed && /^WeChatStyle \S+/m.test(text)) ? "review" : "invalid";
}

function textStatus(bytes) {
  const [a, b, c, d] = bytes;
  const encoding = (a === 255 && b === 254) || (a && !b && c && !d) ? "utf-16le" :
    (a === 254 && b === 255) || (!a && b && !c && d) ? "utf-16be" : "utf-8";
  const partial = bytes.length > LIMIT;
  const sample = partial ? bytes.subarray(0, LIMIT / 2) : bytes;
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(sample, { stream: partial });
  } catch {
    // A lossy decode can preserve timestamps, but must never authorize automation.
    const result = classifyText(new TextDecoder(encoding).decode(sample), partial);
    return ["verified", "review"].includes(result) ? "review" : "encoding";
  }
  const result = classifyText(text, partial);
  if (!partial || result === "verified") return result;
  const tail = new TextDecoder(encoding).decode(bytes.subarray(bytes.length - LIMIT / 2));
  const end = classifyText(tail, true);
  return [result, end].some(s => s === "verified" || s === "review") ? "review" : "parse";
}

// DKZipWriter emits ZIP32 with known local sizes. Inspect only the crash session,
// never extract paths, recurse, or treat an archive as an automatic repair log.
async function dyeArchive(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const short = i => view.getUint16(i, true), word = i => view.getUint32(i, true);
  const end = bytes.length - 22;
  if (end < 30 || word(end) !== 0x06054b50 || word(end+16) + word(end+12) !== end) return false;
  let offset = 0, manifest = false, session;
  for (let i = 0; i < short(end+10) && i < 512; i++) {
    if (offset + 30 > end || word(offset) !== 0x04034b50 || (short(offset+6) & 9)) return false;
    const method = short(offset+8), size = word(offset+18), raw = word(offset+22);
    const nameEnd = offset + 30 + short(offset+26), start = nameEnd + short(offset+28);
    if (start + size > word(end+16) || nameEnd - offset > 1024) return false;
    const name = new TextDecoder().decode(bytes.subarray(offset+30, nameEnd));
    offset = start + size;
    if (name === "manifest.json" && raw > 64 && size > 0) manifest = true;
    if (name === "diagnostics/crash-session.json" && size && size <= LIMIT && raw && raw <= LIMIT) {
      session = { method, raw, data: bytes.subarray(start, offset) };
    }
  }
  if (!manifest || !session || offset !== word(end+16) || word(offset) !== 0x02014b50) return false;
  const { method, raw, data } = session;
  let content = data;
  if (method === 8) {
    let cursor = 0;
    const input = new ReadableStream({ pull(controller) {
      if (cursor >= data.length) return controller.close();
      controller.enqueue(data.slice(cursor, cursor + 512));
      cursor += 512;
    }});
    const reader = input.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    content = new Uint8Array(raw);
    let filled = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > raw) { await reader.cancel(); return false; }
      content.set(value, filled);
      filled += value.length;
    }
    if (filled !== raw) return false;
  } else if (method !== 0 || data.length !== raw) return false;
  const root = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content));
  return root?.schemaVersion?.startsWith("dykiller.debug-session.") && record(root);
}

export async function diagnosticStatus({ kind, ext }, buffer) {
  if (kind !== "file") return "media";
  const bytes = new Uint8Array(buffer);
  if (ext === "zip" || (bytes[0] === 80 && bytes[1] === 75)) {
    try { return await dyeArchive(bytes) ? "review" : "archive"; }
    catch { return "archive"; }
  }
  if (!["log", "txt", "json", "jsonl", "ndjson", "ips", "crash"].includes(ext)) return "invalid";
  if (bytes[0] === 0x89 && bytes[1] === 80 || bytes[0] === 255 && bytes[1] === 216 ||
      /^(?:GIF8|RIFF|%PDF|....ftyp)/s.test(String.fromCharCode(...bytes.subarray(0,8)))) return "media";
  return textStatus(bytes);
}
