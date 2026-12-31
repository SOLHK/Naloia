import { logRequirement } from "../public/diagnostic-status.js";
import { diagnosticStatus } from "./diagnostic-log.js";
import { PLUGINS } from "./plugins.js";
import {
  ATTACHMENT_RETENTION_MS,
  FEEDBACK_STATUS_LABELS, LEGACY_FEEDBACK_STATUSES
} from "../public/feedback-status.js";

const VALID_TYPES = new Set(["bug", "feature"]);
const VALID_STATUSES = new Set(Object.keys(FEEDBACK_STATUS_LABELS));
const STATUS_ALIASES = new Map([
  ...Object.entries(LEGACY_FEEDBACK_STATUSES),
  ...Object.entries(FEEDBACK_STATUS_LABELS).flatMap(([value, label]) => [[value, value], [label, value]])
]);
const STORED_STATUS = "COALESCE(NULLIF(TRIM(CASE WHEN json_valid(review_json) THEN json_extract(review_json, '$.status') END), ''), TRIM(status))";
const NORMALIZED_STATUS = `CASE ${STORED_STATUS}
  ${Array.from(STATUS_ALIASES, ([alias, status]) => `WHEN '${alias.replaceAll("'", "''")}' THEN '${status}'`).join(" ")}
  ELSE 'pending' END`;
const FEEDBACK_PAGE_SIZE = 100;
// NULL sorts resolved tickets last and excludes them from the age reminder.
const REVIEW_GROUP = `CASE (${NORMALIZED_STATUS})
  WHEN 'pending' THEN 0
  WHEN 'need_info' THEN 1
  WHEN 'completed' THEN NULL
  WHEN 'rejected' THEN NULL
  WHEN 'closed' THEN NULL
  ELSE 2 END`;
const PRIORITIES = new Set(["normal", "low", "high", "urgent"]);
const VALID_PLUGIN_IDS = new Set([...PLUGINS.map((p) => p.id), "general"]);

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_ATTACHMENTS = 6;
const ADMIN_COOKIE_NAME = "naloia_admin";
const ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;
const USER_COOKIE_NAME = "naloia_user";
const USER_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const USERNAME_RE = /^[a-zA-Z0-9_\u4e00-\u9fa5.-]{2,24}$/;
const TRACKING_CODE_RE = /^NL-[A-Z0-9]{4,12}$/;

const SAFE_IMAGE_MIMES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/jpg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"]
]);

const SAFE_VIDEO_MIMES = new Map([
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"]
]);

const ALLOWED_FILE_EXTS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "heic",
  "mp4", "mov", "webm",
  "log", "txt", "json", "jsonl", "ndjson", "ips", "crash", "zip", "plist", "md"
]);

const FORBIDDEN_EXTS = new Set(["html", "htm", "svg", "js", "mjs", "cjs", "exe", "sh", "bat"]);
const SAFE_MEDIA_KEY_RE = /^uploads\/\d{4}-\d{2}\/[A-Za-z0-9._-]+$/;
const EXPIRED_ATTACHMENTS_JSON = JSON.stringify([{ expired: true }]);

const TABLE_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS feedback_items (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL CHECK (type IN ('bug', 'feature')),
    plugin_id TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    plugin_version TEXT NOT NULL DEFAULT '',
    device_env TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'planned', 'in_progress', 'completed', 'declined')),
    dev_note TEXT NOT NULL DEFAULT '',
    review_json TEXT NOT NULL DEFAULT '{}',
    attachments_json TEXT NOT NULL DEFAULT '[]',
    user_id TEXT NOT NULL DEFAULT '',
    author_name TEXT NOT NULL DEFAULT '',
    tracking_code TEXT NOT NULL DEFAULT '',
    dev_updated_at TEXT NOT NULL DEFAULT '',
    user_seen_at TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL DEFAULT '',
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_login_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS user_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`
];

const FEEDBACK_EXTRA_COLUMNS = [
  { name: "review_json", ddl: "ALTER TABLE feedback_items ADD COLUMN review_json TEXT NOT NULL DEFAULT '{}'" },
  { name: "user_id", ddl: "ALTER TABLE feedback_items ADD COLUMN user_id TEXT NOT NULL DEFAULT ''" },
  { name: "author_name", ddl: "ALTER TABLE feedback_items ADD COLUMN author_name TEXT NOT NULL DEFAULT ''" },
  { name: "tracking_code", ddl: "ALTER TABLE feedback_items ADD COLUMN tracking_code TEXT NOT NULL DEFAULT ''" },
  { name: "dev_updated_at", ddl: "ALTER TABLE feedback_items ADD COLUMN dev_updated_at TEXT NOT NULL DEFAULT ''" },
  { name: "user_seen_at", ddl: "ALTER TABLE feedback_items ADD COLUMN user_seen_at TEXT NOT NULL DEFAULT ''" }
];

const INDEX_STATEMENTS = [
  `CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback_items(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_feedback_type_status ON feedback_items(type, status)`,
  `CREATE INDEX IF NOT EXISTS idx_feedback_user_id ON feedback_items(user_id, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_feedback_tracking_code ON feedback_items(tracking_code)`,
  `CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id)`
];

const initializedDbs = new WeakMap();

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
}

async function ensureSchema(db) {
  if (!initializedDbs.has(db)) {
    initializedDbs.set(db, initializeSchema(db).catch(error => {
      initializedDbs.delete(db);
      throw error;
    }));
  }
  return initializedDbs.get(db);
}

async function initializeSchema(db) {
  for (const sql of TABLE_STATEMENTS) {
    await db.prepare(sql).run();
  }

  let existingCols = null;
  try {
    const info = await db.prepare("PRAGMA table_info(feedback_items)").all();
    if (info && Array.isArray(info.results) && info.results.length > 0) {
      existingCols = new Set(info.results.map((col) => col.name));
    }
  } catch {
    existingCols = null;
  }

  for (const col of FEEDBACK_EXTRA_COLUMNS) {
    if (existingCols && existingCols.has(col.name)) continue;
    if (!existingCols) continue;
    try {
      await db.prepare(col.ddl).run();
    } catch (error) {
      if (!String(error.message).includes(`duplicate column name: ${col.name}`)) throw error;
    }
  }

  for (const sql of INDEX_STATEMENTS) {
    await db.prepare(sql).run();
  }

}

/* ==========================================================================
   Crypto & Developer Session Cookie Helpers
   ========================================================================== */
function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Bytes(text) {
  const data = new TextEncoder().encode(String(text || ""));
  const hash = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(hash);
}

async function signAdminPayload(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`naloia-admin-v1:${secret}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return bytesToHex(new Uint8Array(sig));
}

function parseCookies(request) {
  const header = request.headers.get("cookie") || "";
  const map = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = v;
  }
  return map;
}

export async function isAdminRequest(request, env) {
  if (!env || !env.ADMIN_PASSWORD) return false;
  const cookies = parseCookies(request);
  const raw = cookies[ADMIN_COOKIE_NAME];
  if (!raw || !raw.includes(".")) return false;
  const [expStr, sigHex] = raw.split(".");
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now() || !/^[a-f0-9]{64}$/.test(sigHex)) {
    return false;
  }
  const expected = await signAdminPayload(expStr, env.ADMIN_PASSWORD);
  return timingSafeEqualBytes(
    new TextEncoder().encode(sigHex),
    new TextEncoder().encode(expected)
  );
}

function buildNamedCookieHeader(request, name, value, maxAgeSeconds) {
  const isHttps = new URL(request.url).protocol === "https:";
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
}

function buildCookieHeader(request, value, maxAgeSeconds) {
  return buildNamedCookieHeader(request, ADMIN_COOKIE_NAME, value, maxAgeSeconds);
}

async function sha256Hex(text) {
  return bytesToHex(await sha256Bytes(text));
}

function hexToBytes(hex) {
  const clean = String(hex || "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function hashUserPassword(password, saltHex) {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(String(password || "")),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: hexToBytes(saltHex),
      iterations: 100000,
      hash: "SHA-256"
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derived));
}

function randomHex(byteCount = 16) {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function generateTrackingCode() {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let code = "NL-";
  for (let i = 0; i < bytes.length; i += 1) {
    code += alphabet[bytes[i] % alphabet.length];
  }
  return code;
}

function serializePublicUser(userRow) {
  if (!userRow) return null;
  return {
    id: userRow.id,
    username: userRow.username,
    displayName: userRow.display_name || userRow.username
  };
}

export async function getSessionUser(request, env) {
  if (!env || !env.DB) return null;
  const cookies = parseCookies(request);
  const token = cookies[USER_COOKIE_NAME];
  if (!token || token.length < 16) return null;

  await ensureSchema(env.DB);
  const tokenHash = await sha256Hex(token);
  const session = await env.DB.prepare(
    "SELECT token_hash, user_id, expires_at FROM user_sessions WHERE token_hash = ?"
  )
    .bind(tokenHash)
    .first();

  if (!session || !session.expires_at || Date.parse(session.expires_at) < Date.now()) {
    if (session) {
      await env.DB.prepare("DELETE FROM user_sessions WHERE token_hash = ?").bind(tokenHash).run();
    }
    return null;
  }

  const user = await env.DB.prepare(
    "SELECT id, username, display_name, created_at FROM users WHERE id = ?"
  )
    .bind(session.user_id)
    .first();

  return serializePublicUser(user);
}

async function createUserSession(request, env, userId) {
  const token = randomHex(24);
  const tokenHash = await sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + USER_SESSION_TTL_SECONDS * 1000).toISOString();

  await env.DB.prepare(
    "INSERT INTO user_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(tokenHash, userId, expiresAt, now.toISOString())
    .run();

  return buildNamedCookieHeader(request, USER_COOKIE_NAME, token, USER_SESSION_TTL_SECONDS);
}

async function claimTrackingCodesForUser(db, user, rawCodes) {
  if (!db || !user || !Array.isArray(rawCodes) || rawCodes.length === 0) return 0;
  const uniqueCodes = Array.from(
    new Set(
      rawCodes
        .map((c) => String(c || "").trim().toUpperCase())
        .filter((c) => TRACKING_CODE_RE.test(c))
    )
  ).slice(0, 20);

  let claimed = 0;
  const authorName = user.displayName || user.username;
  for (const code of uniqueCodes) {
    const existing = await db
      .prepare("SELECT id, user_id FROM feedback_items WHERE tracking_code = ?")
      .bind(code)
      .first();
    if (existing && !existing.user_id) {
      const result = await db
        .prepare("UPDATE feedback_items SET user_id = ?, author_name = ? WHERE id = ? AND user_id = ''")
        .bind(user.id, authorName, existing.id)
        .run();
      claimed += result.meta?.changes || 0;
    }
  }
  return claimed;
}

async function getUserFeedbackStats(db, userId) {
  if (!db || !userId) return { total: 0, unread: 0 };
  const result = await db
    .prepare("SELECT id, dev_updated_at, user_seen_at FROM feedback_items WHERE user_id = ?")
    .bind(userId)
    .all();
  const rows = Array.isArray(result && result.results) ? result.results : [];
  let unread = 0;
  for (const row of rows) {
    if (row.dev_updated_at && (!row.user_seen_at || row.dev_updated_at > row.user_seen_at)) {
      unread += 1;
    }
  }
  return { total: rows.length, unread };
}

/* ==========================================================================
   Attachment Validation & Helpers
   ========================================================================== */
function getExtension(filename) {
  const base = String(filename || "").trim().toLowerCase();
  const idx = base.lastIndexOf(".");
  return idx > 0 ? base.slice(idx + 1) : "";
}

function sanitizeFilename(filename, fallbackExt = "bin") {
  const raw = String(filename || "file").trim();
  const ext = getExtension(raw);
  const stem = (ext ? raw.slice(0, -(ext.length + 1)) : raw)
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48).replace(/\.{2,}/g, ".").replace(/\.$/, "") || "attachment";
  const safeExt = (ext && ALLOWED_FILE_EXTS.has(ext) ? ext : fallbackExt).replace(/[^a-z0-9]/g, "");
  return `${stem}.${safeExt || "bin"}`;
}

export function inspectUploadFile(filename, mimeType, size) {
  const numSize = Number(size) || 0;
  if (numSize <= 0) {
    return { ok: false, error: "文件为空，请重新导出后上传" };
  }
  if (numSize > MAX_FILE_BYTES) {
    return { ok: false, error: "单个文件不能超过 25 MB" };
  }

  const mime = String(mimeType || "").toLowerCase().split(";")[0].trim();
  const ext = /\.ips\.synced$/i.test(filename) ? "ips" : getExtension(filename);

  if (FORBIDDEN_EXTS.has(ext) || mime === "image/svg+xml" || mime === "text/html" || mime.includes("javascript")) {
    return { ok: false, error: "不支持上传该文件类型" };
  }

  if (SAFE_IMAGE_MIMES.has(mime)) {
    return { ok: true, kind: "image", mime, ext: SAFE_IMAGE_MIMES.get(mime) };
  }
  if (SAFE_VIDEO_MIMES.has(mime)) {
    return { ok: true, kind: "video", mime, ext: SAFE_VIDEO_MIMES.get(mime) };
  }

  // Fallback by extension for browsers that report application/octet-stream (e.g. .mov, .log, .ips, .crash)
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext)) {
    const inferredMime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
    return { ok: true, kind: "image", mime: inferredMime, ext: ext === "jpeg" ? "jpg" : ext };
  }
  if (ext === "mp4" || ext === "webm" || ext === "mov") {
    const inferredMime = ext === "mov" ? "video/quicktime" : `video/${ext}`;
    return { ok: true, kind: "video", mime: inferredMime, ext };
  }
  if (!ext && ["", "application/octet-stream", "text/plain", "application/json", "application/x-ndjson"].includes(mime)) {
    return { ok: true, kind: "file", mime: "application/octet-stream", ext: "txt" };
  }
  if (ALLOWED_FILE_EXTS.has(ext)) {
    return { ok: true, kind: "file", mime: "application/octet-stream", ext };
  }

  return {
    ok: false,
    error: "请上传截图、录屏、日志（LOG/TXT/JSON/JSONL/NDJSON/IPS/CRASH）或附件（ZIP/PLIST/MD）"
  };
}

function parseStoredJson(raw, fallback) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && Array.isArray(parsed) === Array.isArray(fallback) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function feedbackStatus(value, fallback = "") {
  return STATUS_ALIASES.get(String(value ?? "").trim() || String(fallback).trim()) || "pending";
}

export function serializeFeedbackRow(row, currentUserId = "", includeTrackingCode = false) {
  const attachments = parseStoredJson(row.attachments_json, []);
  const isMine = Boolean(currentUserId && row.user_id && row.user_id === currentUserId);
  const hasUpdate = Boolean(
    isMine &&
      row.dev_updated_at &&
      (!row.user_seen_at || row.dev_updated_at > row.user_seen_at)
  );
  const review = parseStoredJson(row.review_json, {});
  const item = {
    id: row.id,
    type: row.type,
    pluginId: row.plugin_id,
    title: row.title,
    description: row.description,
    pluginVersion: row.plugin_version || "",
    deviceEnv: row.device_env || "",
    contact: row.contact || "",
    status: feedbackStatus(review.status, row.status),
    priority: review.priority || "normal",
    deadline: review.deadline || "",
    rejectionReason: review.rejectionReason || "",
    history: Array.isArray(review.history) ? review.history.filter(event => event && typeof event === "object")
      .map(event => ({ ...event, status: feedbackStatus(event.status) })) : (row.dev_updated_at ? [{
      at: row.dev_updated_at, status: feedbackStatus(row.status), priority: "normal", deadline: "", note: row.dev_note
    }] : []),
    devNote: row.dev_note || "",
    authorName: row.author_name || (row.user_id ? "注册用户" : "匿名用户"),
    isMine,
    hasUpdate,
    devUpdatedAt: row.dev_updated_at || "",
    attachmentsExpired: attachments.some(a => a?.expired === true),
    attachments: attachments.filter(a => a?.key && !a.expired).map((a) => ({
      ...a,
      url: `/api/feedback/media/${a.key}?item=${encodeURIComponent(row.id)}`
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (item.type === "bug" && item.status === "pending" && logRequirement(item.attachments).review) {
    item.logReview = true;
  }
  if (includeTrackingCode || isMine) {
    item.trackingCode = row.tracking_code || "";
  }
  return item;
}

function randomId(prefix) {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Date.now().toString(36)}_${bytesToHex(bytes)}`;
}

/* ==========================================================================
   Route Handlers
   ========================================================================== */
export async function handleAdminAuth(request, env) {
  const url = new URL(request.url);
  const configured = Boolean(env && env.ADMIN_PASSWORD);

  if (url.pathname === "/api/admin/feedback/cleanup") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    if (!(await isAdminRequest(request, env))) return jsonResponse({ error: "仅开发者可清理附件" }, 401);
    if (!env.DB || !env.FEEDBACK_BUCKET) return jsonResponse({ error: "数据库或附件存储未配置" }, 503);
    const body = await request.json().catch(() => null);
    if (body?.confirm !== true) return jsonResponse({ error: "请先确认清理操作" }, 400);
    try {
      return jsonResponse({ ok: true, ...await cleanupExpiredAttachments(env) });
    } catch (error) {
      console.error("Feedback attachment cleanup failed", error);
      return jsonResponse({ error: "本次清理未全部完成，请稍后重试" }, 503);
    }
  }

  if (url.pathname === "/api/admin/me") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    const isAdmin = await isAdminRequest(request, env);
    return jsonResponse({ isAdmin, configured });
  }

  if (url.pathname === "/api/admin/login") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    if (!configured) {
      return jsonResponse({ error: "服务端尚未配置 ADMIN_PASSWORD 环境变量" }, 503);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "请求格式错误" }, 400);
    }

    const password = typeof body.password === "string" ? body.password : "";
    if (!password) {
      return jsonResponse({ error: "请输入开发者口令" }, 400);
    }

    const [inputHash, expectedHash] = await Promise.all([
      sha256Bytes(password),
      sha256Bytes(env.ADMIN_PASSWORD)
    ]);

    if (!timingSafeEqualBytes(inputHash, expectedHash)) {
      return jsonResponse({ error: "开发者口令不正确" }, 401);
    }

    const expStr = String(Date.now() + ADMIN_SESSION_TTL_SECONDS * 1000);
    const sig = await signAdminPayload(expStr, env.ADMIN_PASSWORD);
    const cookie = buildCookieHeader(request, `${expStr}.${sig}`, ADMIN_SESSION_TTL_SECONDS);

    return jsonResponse(
      { ok: true, isAdmin: true },
      200,
      { "set-cookie": cookie }
    );
  }

  if (url.pathname === "/api/admin/logout") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    return jsonResponse(
      { ok: true, isAdmin: false },
      200,
      { "set-cookie": buildCookieHeader(request, "", 0) }
    );
  }

  return jsonResponse({ error: "Not Found" }, 404);
}

export async function handleUserAuth(request, env) {
  const url = new URL(request.url);
  const dbConfigured = Boolean(env && env.DB);

  if (url.pathname === "/api/auth/me") {
    if (request.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);
    if (!dbConfigured) return jsonResponse({ user: null, myStats: { total: 0, unread: 0 } });
    const user = await getSessionUser(request, env);
    const myStats = user ? await getUserFeedbackStats(env.DB, user.id) : { total: 0, unread: 0 };
    return jsonResponse({ user, myStats });
  }

  if (url.pathname === "/api/auth/register") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB），暂无法注册账号" }, 503);
    }

    await ensureSchema(env.DB);

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "请求格式错误" }, 400);
    }

    const rawUsername = String(body.username || "").trim();
    const normalizedUsername = rawUsername.toLowerCase();
    const displayName = String(body.displayName || rawUsername).trim().slice(0, 24) || rawUsername;
    const password = typeof body.password === "string" ? body.password : "";

    if (!USERNAME_RE.test(rawUsername)) {
      return jsonResponse({ error: "用户名需为 2-24 位字母、数字、中文、下划线或点号" }, 400);
    }
    if (password.length < 6 || password.length > 128) {
      return jsonResponse({ error: "密码长度需在 6 至 128 位之间" }, 400);
    }

    const existing = await env.DB.prepare("SELECT id FROM users WHERE username = ?")
      .bind(normalizedUsername)
      .first();
    if (existing) {
      return jsonResponse({ error: "该用户名已被注册，请直接登录或更换用户名" }, 409);
    }

    const userId = randomId("usr");
    const salt = randomHex(16);
    const passwordHash = await hashUserPassword(password, salt);
    const now = new Date().toISOString();

    await env.DB.prepare(
      "INSERT INTO users (id, username, display_name, password_hash, password_salt, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(userId, normalizedUsername, displayName, passwordHash, salt, now, now)
      .run();

    const user = { id: userId, username: normalizedUsername, displayName };
    const claimedCount = await claimTrackingCodesForUser(env.DB, user, body.claimTrackingCodes);
    const cookie = await createUserSession(request, env, userId);
    const myStats = await getUserFeedbackStats(env.DB, userId);

    return jsonResponse(
      { ok: true, user, claimedCount, myStats },
      201,
      { "set-cookie": cookie }
    );
  }

  if (url.pathname === "/api/auth/login") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB），暂无法登录" }, 503);
    }

    await ensureSchema(env.DB);

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "请求格式错误" }, 400);
    }

    const normalizedUsername = String(body.username || "").trim().toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";

    if (!normalizedUsername || !password) {
      return jsonResponse({ error: "请输入用户名和密码" }, 400);
    }

    const userRow = await env.DB.prepare("SELECT * FROM users WHERE username = ?")
      .bind(normalizedUsername)
      .first();
    if (!userRow) {
      return jsonResponse({ error: "用户名或密码错误" }, 401);
    }

    const computedHash = await hashUserPassword(password, userRow.password_salt);
    const match = timingSafeEqualBytes(
      new TextEncoder().encode(computedHash),
      new TextEncoder().encode(userRow.password_hash)
    );
    if (!match) {
      return jsonResponse({ error: "用户名或密码错误" }, 401);
    }

    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE users SET last_login_at = ? WHERE id = ?")
      .bind(now, userRow.id)
      .run();

    const user = serializePublicUser(userRow);
    const claimedCount = await claimTrackingCodesForUser(env.DB, user, body.claimTrackingCodes);
    const cookie = await createUserSession(request, env, user.id);
    const myStats = await getUserFeedbackStats(env.DB, user.id);

    return jsonResponse(
      { ok: true, user, claimedCount, myStats },
      200,
      { "set-cookie": cookie }
    );
  }

  if (url.pathname === "/api/auth/logout") {
    if (request.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
    if (dbConfigured) {
      const cookies = parseCookies(request);
      const token = cookies[USER_COOKIE_NAME];
      if (token) {
        await ensureSchema(env.DB);
        const tokenHash = await sha256Hex(token);
        await env.DB.prepare("DELETE FROM user_sessions WHERE token_hash = ?")
          .bind(tokenHash)
          .run();
      }
    }
    return jsonResponse(
      { ok: true, user: null },
      200,
      { "set-cookie": buildNamedCookieHeader(request, USER_COOKIE_NAME, "", 0) }
    );
  }

  return jsonResponse({ error: "Not Found" }, 404);
}

export async function handleFeedbackUpload(request, env) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  if (!env || !env.FEEDBACK_BUCKET) {
    return jsonResponse(
      { error: "尚未在 Cloudflare 绑定 R2 存储桶（FEEDBACK_BUCKET），暂无法上传附件" },
      503
    );
  }

  let formData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: "无效的表单上传请求" }, 400);
  }

  const file = formData.get("file");
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    return jsonResponse({ error: "未找到上传文件" }, 400);
  }

  const check = inspectUploadFile(file.name, file.type, file.size);
  if (!check.ok) {
    return jsonResponse({ error: check.error }, 400);
  }

  const now = new Date();
  const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const safeName = sanitizeFilename(file.name, check.ext);
  const key = `uploads/${ym}/${randomId("att")}-${safeName}`;

  const uploadToken = randomHex();
  const buffer = await file.arrayBuffer();
  const status = await diagnosticStatus(check, buffer);
  const diagnostic = status === "verified";
  await env.FEEDBACK_BUCKET.put(key, buffer, {
    httpMetadata: {
      contentType: check.mime
    },
    customMetadata: {
      originalName: String(file.name || safeName).slice(0, 120),
      kind: check.kind,
      diagnostic: diagnostic ? "true" : status,
      uploadToken
    }
  });

  return jsonResponse({
    attachment: {
      key,
      uploadToken,
      name: String(file.name || safeName).slice(0, 120),
      mime: check.mime,
      size: buffer.byteLength,
      diagnostic,
      diagnosticStatus: status,
      kind: check.kind,
      url: `/api/feedback/media/${key}`
    }
  }, 201);
}

function verifiedDiagnostic(object) {
  return object?.size > 0 && object.customMetadata?.kind === "file" && object.customMetadata.diagnostic === "true";
}

// A stored reference can outlive the R2 object. Check metadata only, never read the log.
export async function diagnosticAvailable(bucket, row) {
  if (!bucket) return false;
  for (const att of parseStoredJson(row.attachments_json, [])) {
    if (att?.diagnostic === true && !att.expired && typeof att.key === "string" &&
        SAFE_MEDIA_KEY_RE.test(att.key) && !att.key.includes("..") && verifiedDiagnostic(await bucket.head(att.key))) return true;
  }
  return false;
}

async function readUploadedAttachments(bucket, attachments) {
  if (!attachments.length) return [];
  if (!bucket || attachments.length > MAX_ATTACHMENTS) return null;
  const verified = [];
  const keys = new Set();
  for (const att of attachments) {
    if (typeof att?.key !== "string" || !SAFE_MEDIA_KEY_RE.test(att.key) ||
        att.key.includes("..") || keys.has(att.key) ||
        typeof att.uploadToken !== "string" || !/^[a-f0-9]{32}$/.test(att.uploadToken)) return null;
    const object = await bucket.head(att.key);
    const meta = object?.customMetadata;
    if (!meta || att.uploadToken !== meta.uploadToken) return null;
    keys.add(att.key);
    verified.push({
      key: att.key,
      name: meta.originalName,
      mime: object.httpMetadata.contentType,
      kind: meta.kind,
      diagnostic: verifiedDiagnostic(object),
      diagnosticStatus: meta.diagnostic === "true" ? "verified" : meta.diagnostic,
      size: object.size
    });
  }
  return verified;
}

export async function handleFeedbackMedia(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }
  if (!env || !env.FEEDBACK_BUCKET) {
    return jsonResponse({ error: "R2 storage not bound" }, 503);
  }

  const url = new URL(request.url);
  const prefix = "/api/feedback/media/";
  const rawKey = url.pathname.slice(prefix.length);
  let key;
  try {
    key = decodeURIComponent(rawKey);
  } catch {
    return jsonResponse({ error: "Malformed key" }, 400);
  }

  if (!SAFE_MEDIA_KEY_RE.test(key) || key.includes("..")) {
    return jsonResponse({ error: "Invalid media key" }, 400);
  }

  const itemId = url.searchParams.get("item");
  if (!env.DB || !itemId) return jsonResponse({ error: "Attachment not found" }, 404);
  await ensureSchema(env.DB);
  const row = await env.DB.prepare("SELECT * FROM feedback_items WHERE id = ?").bind(itemId).first();
  const user = await getSessionUser(request, env);
  if (!row || !(await isAdminRequest(request, env) || (user && row.user_id === user.id)) ||
      !parseStoredJson(row.attachments_json, []).some(attachment => attachment?.key === key && !attachment.expired)) {
    return jsonResponse({ error: "Attachment not found" }, 404);
  }

  const rangeHeader = request.headers.get("range");
  const object = await env.FEEDBACK_BUCKET.get(
    key,
    rangeHeader ? { range: request.headers } : undefined
  );

  if (!object) {
    return jsonResponse({ error: "Attachment not found" }, 404);
  }

  const metaMime = (object.httpMetadata && object.httpMetadata.contentType) || "application/octet-stream";
  const kind = (object.customMetadata && object.customMetadata.kind) || "file";
  const downloadName = sanitizeFilename((object.customMetadata && object.customMetadata.originalName) || key.split("/").pop());

  const headers = new Headers();
  headers.set("content-type", metaMime);
  headers.set("accept-ranges", "bytes");
  headers.set("cache-control", "private, no-store");
  headers.set("x-content-type-options", "nosniff");

  // Force download for non-media files (logs, zip, crash reports) to prevent any script execution on site origin.
  const isInlineSafe =
    (kind === "image" && SAFE_IMAGE_MIMES.has(metaMime)) ||
    (kind === "video" && SAFE_VIDEO_MIMES.has(metaMime));
  if (!isInlineSafe) {
    headers.set("content-disposition", `attachment; filename="${downloadName}"`);
  }

  if (object.range && rangeHeader) {
    const offset = Number(object.range.offset) || 0;
    const length = Number(object.range.length) || 0;
    const end = length > 0 ? offset + length - 1 : Math.max(0, object.size - 1);
    headers.set("content-range", `bytes ${offset}-${end}/${object.size}`);
    headers.set("content-length", String(length));
    return new Response(request.method === "HEAD" ? null : object.body, {
      status: 206,
      headers
    });
  }

  if (typeof object.size === "number") {
    headers.set("content-length", String(object.size));
  }
  return new Response(request.method === "HEAD" ? null : object.body, {
    status: 200,
    headers
  });
}

export async function cleanupExpiredAttachments(env, now = Date.now()) {
  const { DB: db, FEEDBACK_BUCKET: bucket } = env;
  await ensureSchema(db);
  const cutoff = new Date(now - ATTACHMENT_RETENTION_MS).toISOString();
  const batchSize = 100;
  let cursor = ["", ""];
  let cleaned = 0;

  while (true) {
    const { results: rows } = await db.prepare(`
      SELECT id, created_at, attachments_json FROM feedback_items
      WHERE created_at < ? AND (created_at, id) > (?, ?)
        AND attachments_json NOT IN ('[]', ?)
      ORDER BY created_at, id LIMIT ?
    `).bind(cutoff, ...cursor, EXPIRED_ATTACHMENTS_JSON, batchSize).all();
    if (!rows.length) break;
    cursor = [rows.at(-1).created_at, rows.at(-1).id];
    const targets = rows.map(row => ({
      row,
      keys: parseStoredJson(row.attachments_json, [])
        .filter(att => typeof att?.key === "string" && !att.expired && SAFE_MEDIA_KEY_RE.test(att.key) && !att.key.includes(".."))
        .map(att => att.key)
    })).filter(target => target.keys.length);
    if (!targets.length) continue;
    const keys = [...new Set(targets.flatMap(target => target.keys))];

    // Legacy upload tokens may have registered the same object on more than one ticket.
    const { results: retained } = await db.prepare(`
      SELECT DISTINCT CASE WHEN att.type = 'object' THEN json_extract(att.value, '$.key') END AS object_key
      FROM feedback_items AS feedback,
        json_each(CASE WHEN json_valid(feedback.attachments_json) THEN feedback.attachments_json ELSE '[]' END) AS att
      WHERE feedback.created_at >= ? AND object_key IN (SELECT value FROM json_each(?))
    `).bind(cutoff, JSON.stringify(keys)).all();
    const retainedKeys = new Set(retained.map(row => row.object_key));
    const expiredKeys = keys.filter(key => !retainedKeys.has(key));
    if (expiredKeys.length) await bucket.delete(expiredKeys);

    // Remove only the keys processed by this batch, preserving concurrent supplements.
    const result = await db.prepare(`
      UPDATE feedback_items AS feedback SET attachments_json = (
        SELECT json_insert(COALESCE(json_group_array(json(att.value)), '[]'), '$[#]', json('{"expired":true}'))
        FROM json_each(feedback.attachments_json) AS att
        WHERE att.type = 'object'
          AND COALESCE(json_extract(att.value, '$.expired'), 0) = 0
          AND COALESCE(json_extract(att.value, '$.key') NOT IN (
            SELECT value FROM json_each(target.value, '$[1]')
          ), 1)
      )
      FROM json_each(?) AS target
      WHERE feedback.id = json_extract(target.value, '$[0]')
        AND EXISTS (
          SELECT 1 FROM json_each(feedback.attachments_json) AS att
          WHERE CASE WHEN att.type = 'object' THEN json_extract(att.value, '$.key') END IN (
            SELECT value FROM json_each(target.value, '$[1]')
          )
        )
    `).bind(JSON.stringify(targets.map(({ row, keys }) => [row.id, keys]))).run();
    cleaned += result.meta.changes;
    if (rows.length < batchSize) break;
  }
  return { cleaned };
}

export async function handleFeedbackApi(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/feedback/upload") {
    return handleFeedbackUpload(request, env);
  }
  if (path.startsWith("/api/feedback/media/")) {
    return handleFeedbackMedia(request, env);
  }

  const dbConfigured = Boolean(env && env.DB);
  const bucketConfigured = Boolean(env && env.FEEDBACK_BUCKET);
  const adminConfigured = Boolean(env && env.ADMIN_PASSWORD);

  // GET /api/feedback/track?code=NL-XXXXXX — lookup single feedback by receipt code
  if (path === "/api/feedback/track" && request.method === "GET") {
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB）" }, 503);
    }
    await ensureSchema(env.DB);
    const code = String(url.searchParams.get("code") || "").trim().toUpperCase();
    if (!TRACKING_CODE_RE.test(code)) {
      return jsonResponse({ error: "请输入有效的回执码（例如 NL-XXXXXX）" }, 400);
    }
    const row = await env.DB.prepare("SELECT * FROM feedback_items WHERE tracking_code = ?")
      .bind(code)
      .first();
    const sessionUser = await getSessionUser(request, env);
    if (!row || (row.user_id && row.user_id !== sessionUser?.id && !(await isAdminRequest(request, env)))) {
      return jsonResponse({ error: "未找到该回执码对应的反馈记录" }, 404);
    }
    return jsonResponse({
      ok: true,
      item: row.user_id
        ? serializeFeedbackRow(row, sessionUser?.id, true)
        : { ...serializeFeedbackRow(row, "", true), contact: "", attachments: [] }
    });
  }

  // POST /api/feedback/claim — bind an anonymous submission to logged-in user
  if (path === "/api/feedback/claim" && request.method === "POST") {
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB）" }, 503);
    }
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) {
      return jsonResponse({ error: "请先登录账号后再绑定反馈记录" }, 401);
    }
    await ensureSchema(env.DB);
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "请求格式错误" }, 400);
    }
    const code = String(body.trackingCode || "").trim().toUpperCase();
    if (!TRACKING_CODE_RE.test(code)) {
      return jsonResponse({ error: "回执码格式无效（例如 NL-XXXXXX）" }, 400);
    }
    const existing = await env.DB.prepare("SELECT * FROM feedback_items WHERE tracking_code = ?")
      .bind(code)
      .first();
    if (!existing) {
      return jsonResponse({ error: "未找到该回执码对应的反馈记录" }, 404);
    }
    if (existing.user_id && existing.user_id !== sessionUser.id) {
      return jsonResponse({ error: "该反馈记录已绑定其他账号" }, 409);
    }
    const authorName = sessionUser.displayName || sessionUser.username;
    if (!existing.user_id) {
      const result = await env.DB.prepare("UPDATE feedback_items SET user_id = ?, author_name = ? WHERE id = ? AND user_id = ''")
        .bind(sessionUser.id, authorName, existing.id)
        .run();
      if (!result.meta?.changes) return jsonResponse({ error: "反馈已绑定，请重新查询" }, 409);
    }
    return jsonResponse({
      ok: true,
      item: serializeFeedbackRow(
        { ...existing, user_id: sessionUser.id, author_name: authorName },
        sessionUser.id,
        true
      )
    });
  }

  // POST /api/feedback/mark-seen — mark all updates for logged-in user as seen
  if (path === "/api/feedback/mark-seen" && request.method === "POST") {
    if (!dbConfigured) return jsonResponse({ error: "尚未绑定 D1 数据库（DB）" }, 503);
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) return jsonResponse({ error: "请先登录" }, 401);
    await ensureSchema(env.DB);
    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE feedback_items SET user_seen_at = ? WHERE user_id = ?")
      .bind(now, sessionUser.id)
      .run();
    return jsonResponse({ ok: true, seenAt: now });
  }

  // POST /api/feedback/:id/seen — mark one item as seen by its owner
  const seenMatch = path.match(/^\/api\/feedback\/([A-Za-z0-9_-]+)\/seen$/);
  if (seenMatch && request.method === "POST") {
    if (!dbConfigured) return jsonResponse({ error: "尚未绑定 D1 数据库（DB）" }, 503);
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) return jsonResponse({ error: "请先登录" }, 401);
    await ensureSchema(env.DB);
    const now = new Date().toISOString();
    await env.DB.prepare("UPDATE feedback_items SET user_seen_at = ? WHERE id = ? AND user_id = ?")
      .bind(now, seenMatch[1], sessionUser.id)
      .run();
    return jsonResponse({ ok: true, seenAt: now });
  }

  // GET /api/feedback — developers see all records, users see their own
  if (path === "/api/feedback" && request.method === "GET") {
    const isAdmin = await isAdminRequest(request, env);
    const sessionUser = dbConfigured ? await getSessionUser(request, env) : null;
    if (!dbConfigured) {
      return jsonResponse({
        configured: false,
        storage: { db: false, r2: bucketConfigured, admin: adminConfigured },
        isAdmin,
        user: null,
        myStats: { total: 0, unread: 0 },
        items: []
      });
    }

    await ensureSchema(env.DB);

    const typeFilter = url.searchParams.get("type") || "all";
    const statusFilter = url.searchParams.get("status") || "all";
    const pluginFilter = url.searchParams.get("plugin") || "all";
    const myStats = sessionUser ? await getUserFeedbackStats(env.DB, sessionUser.id) : { total: 0, unread: 0 };

    const conditions = [];
    const binds = [];

    if (!isAdmin && sessionUser && url.searchParams.get("scope") === "mine") {
      conditions.push("user_id = ?");
      binds.push(sessionUser.id);
    } else if (!isAdmin && sessionUser) {
      conditions.push(`(user_id = ? OR (${NORMALIZED_STATUS}) = 'completed')`);
      binds.push(sessionUser.id);
    } else if (!isAdmin) {
      conditions.push(`(${NORMALIZED_STATUS}) = 'completed'`);
    }
    if (VALID_TYPES.has(typeFilter)) {
      conditions.push("type = ?");
      binds.push(typeFilter);
    }
    if (VALID_STATUSES.has(statusFilter)) {
      conditions.push(`(${NORMALIZED_STATUS}) = ?`);
      binds.push(statusFilter);
    }
    if (VALID_PLUGIN_IDS.has(pluginFilter)) {
      conditions.push("plugin_id = ?");
      binds.push(pluginFilter);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const requestedPage = Number(url.searchParams.get("page"));
    const page = isAdmin && requestedPage > 1 && Number.isInteger(requestedPage)
      && Number.isSafeInteger(requestedPage * FEEDBACK_PAGE_SIZE) ? requestedPage : 1;
    const sql = isAdmin
      ? `SELECT *, ${REVIEW_GROUP} AS review_group FROM feedback_items ${where}
         ORDER BY review_group ASC NULLS LAST,
                  CASE WHEN review_group IS NOT NULL THEN created_at END ASC,
                  created_at DESC, id ASC
         LIMIT ${FEEDBACK_PAGE_SIZE + 1} OFFSET ?`
      : `SELECT * FROM feedback_items ${where} ORDER BY updated_at DESC, created_at DESC LIMIT ${FEEDBACK_PAGE_SIZE}`;
    if (isAdmin) binds.push((page - 1) * FEEDBACK_PAGE_SIZE);
    const stmt = binds.length > 0 ? env.DB.prepare(sql).bind(...binds) : env.DB.prepare(sql);
    const result = await stmt.all();
    const rows = Array.isArray(result && result.results) ? result.results : [];
    const currentUserId = sessionUser ? sessionUser.id : "";
    const now = Date.now();

    return jsonResponse({
      configured: true,
      storage: { db: true, r2: bucketConfigured, admin: adminConfigured },
      isAdmin,
      user: sessionUser,
      myStats,
      ...(isAdmin ? { page, hasMore: rows.length > FEEDBACK_PAGE_SIZE } : {}),
      items: rows.slice(0, FEEDBACK_PAGE_SIZE).map((row) => {
        if (isAdmin || (sessionUser && row.user_id === sessionUser.id)) {
          const item = serializeFeedbackRow(row, currentUserId, isAdmin);
          if (isAdmin && row.review_group != null) {
            const days = Math.floor((now - Date.parse(row.created_at)) / 86_400_000);
            if (days >= 0) item.openDays = days;
          }
          return item;
        }
        return {
          id: row.id, title: row.title, type: row.type, pluginId: row.plugin_id,
          status: "completed", createdAt: row.created_at, devUpdatedAt: row.dev_updated_at, publicOnly: true
        };
      })
    });
  }

  // POST /api/feedback — public submit bug or feature request (login optional)
  if (path === "/api/feedback" && request.method === "POST") {
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB），请先在 Cloudflare 后台绑定" }, 503);
    }

    await ensureSchema(env.DB);
    const sessionUser = await getSessionUser(request, env);

    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "请求格式错误" }, 400);
    }

    // Silent honeypot check
    if (body.website && String(body.website).trim() !== "") {
      return jsonResponse({ ok: true, item: null }, 201);
    }

    const type = String(body.type || "").trim();
    const pluginId = String(body.pluginId || "").trim();
    const title = String(body.title || "").trim();
    const description = String(body.description || "").trim();
    const pluginVersion = String(body.pluginVersion || "").trim().slice(0, 60);
    const deviceEnv = String(body.deviceEnv || "").trim().slice(0, 120);
    const contact = String(body.contact || "").trim().slice(0, 80);

    if (!VALID_TYPES.has(type)) {
      return jsonResponse({ error: "无效的提交类型（仅支持 Bug 或功能需求）" }, 400);
    }
    if (!VALID_PLUGIN_IDS.has(pluginId)) {
      return jsonResponse({ error: "请选择有效的插件" }, 400);
    }
    if (title.length < 2 || title.length > 120) {
      return jsonResponse({ error: "标题长度需在 2 至 120 字之间" }, 400);
    }
    if (description.length < 4 || description.length > 4000) {
      return jsonResponse({ error: "详细描述需在 4 至 4000 字之间" }, 400);
    }

    const rawAttachments = Array.isArray(body.attachments) ? body.attachments : [];
    if (rawAttachments.length > MAX_ATTACHMENTS) {
      return jsonResponse({ error: `最多只能附带 ${MAX_ATTACHMENTS} 个文件` }, 400);
    }

    const safeAttachments = await readUploadedAttachments(env.FEEDBACK_BUCKET, rawAttachments);
    if (!safeAttachments) return jsonResponse({ error: "附件凭证无效，请重新上传" }, 400);

    if (type === "bug") {
      const result = logRequirement(safeAttachments);
      if (!result.accepted) return jsonResponse({ error: result.message }, 400);
    }

    const id = randomId(type === "bug" ? "bug" : "feat");
    const trackingCode = generateTrackingCode();
    const now = new Date().toISOString();
    const userId = sessionUser ? sessionUser.id : "";
    const authorName = sessionUser ? sessionUser.displayName || sessionUser.username : "";
    const userSeenAt = sessionUser ? now : "";

    await env.DB.prepare(
      `INSERT INTO feedback_items
        (id, type, plugin_id, title, description, plugin_version, device_env, contact, status, dev_note, attachments_json, user_id, author_name, tracking_code, dev_updated_at, user_seen_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?, ?, ?, '', ?, ?, ?)`
    )
      .bind(
        id,
        type,
        pluginId,
        title,
        description,
        pluginVersion,
        deviceEnv,
        contact,
        JSON.stringify(safeAttachments),
        userId,
        authorName,
        trackingCode,
        userSeenAt,
        now,
        now
      )
      .run();

    const row = {
      id,
      type,
      plugin_id: pluginId,
      title,
      description,
      plugin_version: pluginVersion,
      device_env: deviceEnv,
      contact,
      status: "pending",
      dev_note: "",
      attachments_json: JSON.stringify(safeAttachments),
      user_id: userId,
      author_name: authorName,
      tracking_code: trackingCode,
      dev_updated_at: "",
      user_seen_at: userSeenAt,
      created_at: now,
      updated_at: now
    };

    return jsonResponse({ ok: true, item: serializeFeedbackRow(row, userId, true) }, 201);
  }

  const supplementMatch = path.match(/^\/api\/feedback\/([A-Za-z0-9_-]+)\/attachments$/);
  if (supplementMatch && request.method === "POST") {
    const user = await getSessionUser(request, env);
    if (!user) return jsonResponse({ error: "请登录并绑定该反馈后补传附件" }, 401);
    await ensureSchema(env.DB);
    const id = supplementMatch[1];
    const row = await env.DB.prepare("SELECT * FROM feedback_items WHERE id = ?").bind(id).first();
    if (!row || row.user_id !== user.id) return jsonResponse({ error: "未找到反馈" }, 404);

    const body = await request.json().catch(() => null);
    const attachments = await readUploadedAttachments(env.FEEDBACK_BUCKET, Array.isArray(body?.attachments) ? body.attachments : []);
    if (!attachments?.length) return jsonResponse({ error: "请选择有效的附件" }, 400);
    const existing = parseStoredJson(row.attachments_json, []);
    const added = attachments.filter(att => !existing.some(saved => saved.key === att.key));
    if (existing.filter(att => !att.expired).length + added.length > MAX_ATTACHMENTS) {
      return jsonResponse({ error: `每条反馈最多附带 ${MAX_ATTACHMENTS} 个文件` }, 400);
    }
    if (!added.length) return jsonResponse({ item: serializeFeedbackRow(row, user.id) });
    const now = new Date().toISOString();
    const next = JSON.stringify([...existing, ...added.map(att => ({ ...att, addedAt: now }))]);
    const result = await env.DB.prepare(
      "UPDATE feedback_items SET attachments_json = ?, updated_at = ? WHERE id = ? AND user_id = ? AND attachments_json = ?"
    ).bind(next, now, id, user.id, row.attachments_json).run();
    if (!result.meta?.changes) return jsonResponse({ error: "附件列表已更新，请重试" }, 409);
    return jsonResponse({ item: serializeFeedbackRow({ ...row, attachments_json: next, updated_at: now }, user.id) });
  }

  // PATCH / DELETE /api/feedback/:id — Developer ONLY
  const itemMatch = path.match(/^\/api\/feedback\/([A-Za-z0-9_-]+)$/);
  if (itemMatch) {
    const id = itemMatch[1];
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB）" }, 503);
    }

    const isAdmin = await isAdminRequest(request, env);
    if (!isAdmin) {
      return jsonResponse({ error: "仅开发者可执行审核操作，请先登录" }, 401);
    }

    await ensureSchema(env.DB);

    if (request.method === "PATCH") {
      let body;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "请求格式错误" }, 400);
      }

      const existing = await env.DB.prepare("SELECT * FROM feedback_items WHERE id = ?").bind(id).first();
      if (!existing) {
        return jsonResponse({ error: "该反馈记录不存在" }, 404);
      }

      const current = serializeFeedbackRow(existing);
      const status = body?.status ?? current.status;
      const priority = body?.priority ?? current.priority;
      const note = body?.devNote === undefined ? current.devNote : String(body.devNote || "").trim().slice(0, 2000);
      const rejectionReason = status === "rejected" ? String(body?.rejectionReason ?? current.rejectionReason).trim().slice(0, 500) : "";
      const deadline = priority === "urgent" ? (body?.deadline ?? current.deadline) : "";
      if (!VALID_STATUSES.has(status) || !PRIORITIES.has(priority)) {
        return jsonResponse({ error: "无效的处理状态或优先级" }, 400);
      }
      if (deadline !== "" && (typeof deadline !== "string" || !Number.isFinite(Date.parse(deadline)) ||
          new Date(deadline).toISOString() !== deadline)) {
        return jsonResponse({ error: "无效的完成时间" }, 400);
      }
      if (status === current.status && priority === current.priority && deadline === current.deadline && note === current.devNote && rejectionReason === current.rejectionReason) {
        return jsonResponse({ ok: true, item: serializeFeedbackRow(existing, "", true) });
      }

      const now = new Date(Math.max(Date.now(), (Date.parse(existing.dev_updated_at) || 0) + 1)).toISOString();
      const review = JSON.stringify({
        status, priority, deadline, rejectionReason,
        history: [...current.history, { at: now, status, priority, deadline, rejectionReason, note }]
      });
      const result = await env.DB.prepare(
        "UPDATE feedback_items SET review_json = ?, dev_note = ?, dev_updated_at = ?, updated_at = ? WHERE id = ? AND review_json = ?"
      ).bind(review, note, now, now, id, existing.review_json || "{}").run();
      if (!result.meta?.changes) return jsonResponse({ error: "审核记录已有更新，请重新打开详情" }, 409);
      return jsonResponse({
        ok: true,
        item: serializeFeedbackRow({
          ...existing, review_json: review, dev_note: note, dev_updated_at: now, updated_at: now
        }, "", true)
      });
    }

    if (request.method === "DELETE") {
      const existing = await env.DB.prepare("SELECT * FROM feedback_items WHERE id = ?").bind(id).first();
      if (!existing) {
        return jsonResponse({ error: "该反馈记录不存在" }, 404);
      }

      await env.DB.prepare("DELETE FROM feedback_items WHERE id = ?").bind(id).run();

      // Best-effort cleanup of R2 attachments
      if (env.FEEDBACK_BUCKET) {
        try {
          const atts = JSON.parse(existing.attachments_json || "[]");
          if (Array.isArray(atts)) {
            for (const att of atts) {
              if (att && typeof att.key === "string" && SAFE_MEDIA_KEY_RE.test(att.key)) {
                await env.FEEDBACK_BUCKET.delete(att.key);
              }
            }
          }
        } catch {
          // Ignore cleanup errors
        }
      }

      return jsonResponse({ ok: true, id });
    }

    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  return jsonResponse({ error: "Not Found" }, 404);
}
