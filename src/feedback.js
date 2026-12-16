import { PLUGINS } from "./plugins.js";

const VALID_TYPES = new Set(["bug", "feature"]);
const VALID_STATUSES = new Set(["pending", "planned", "in_progress", "completed", "declined"]);
const VALID_PLUGIN_IDS = new Set([...PLUGINS.map((p) => p.id), "general"]);

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB per file
const MAX_ATTACHMENTS = 6;
const ADMIN_COOKIE_NAME = "naloia_admin";
const ADMIN_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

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
  "log", "txt", "json", "ips", "crash", "zip", "plist", "md"
]);

const FORBIDDEN_EXTS = new Set(["html", "htm", "svg", "js", "mjs", "cjs", "exe", "sh", "bat"]);
const SAFE_MEDIA_KEY_RE = /^uploads\/\d{4}-\d{2}\/[A-Za-z0-9._-]+$/;

const SCHEMA_STATEMENTS = [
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
    attachments_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback_items(created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_feedback_type_status ON feedback_items(type, status)`
];

const initializedDbs = new WeakSet();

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
  if (!db) return false;
  if (initializedDbs.has(db)) return true;
  for (const sql of SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  initializedDbs.add(db);
  return true;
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

function buildCookieHeader(request, value, maxAgeSeconds) {
  const isHttps = new URL(request.url).protocol === "https:";
  const parts = [
    `${ADMIN_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (isHttps) parts.push("Secure");
  return parts.join("; ");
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
    .slice(0, 48) || "attachment";
  const safeExt = (ext && ALLOWED_FILE_EXTS.has(ext) ? ext : fallbackExt).replace(/[^a-z0-9]/g, "");
  return `${stem}.${safeExt || "bin"}`;
}

export function inspectUploadFile(filename, mimeType, size) {
  const numSize = Number(size) || 0;
  if (numSize <= 0) {
    return { ok: false, error: "文件不能为空" };
  }
  if (numSize > MAX_FILE_BYTES) {
    return { ok: false, error: "单个文件不能超过 25 MB" };
  }

  const mime = String(mimeType || "").toLowerCase().split(";")[0].trim();
  const ext = getExtension(filename);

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
  if (ALLOWED_FILE_EXTS.has(ext)) {
    return { ok: true, kind: "file", mime: "application/octet-stream", ext };
  }

  return {
    ok: false,
    error: "仅支持截图（PNG/JPG/WebP/GIF）、视频（MP4/MOV/WebM）与日志压缩包（LOG/TXT/JSON/IPS/CRASH/ZIP）"
  };
}

function serializeFeedbackRow(row) {
  let attachments = [];
  try {
    const parsed = JSON.parse(row.attachments_json || "[]");
    if (Array.isArray(parsed)) attachments = parsed;
  } catch {
    attachments = [];
  }
  return {
    id: row.id,
    type: row.type,
    pluginId: row.plugin_id,
    title: row.title,
    description: row.description,
    pluginVersion: row.plugin_version || "",
    deviceEnv: row.device_env || "",
    contact: row.contact || "",
    status: row.status,
    devNote: row.dev_note || "",
    attachments: attachments.map((a) => ({
      ...a,
      url: `/api/feedback/media/${a.key}`
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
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

  const buffer = await file.arrayBuffer();
  await env.FEEDBACK_BUCKET.put(key, buffer, {
    httpMetadata: {
      contentType: check.mime
    },
    customMetadata: {
      originalName: String(file.name || safeName).slice(0, 120),
      kind: check.kind
    }
  });

  return jsonResponse({
    attachment: {
      key,
      name: String(file.name || safeName).slice(0, 120),
      mime: check.mime,
      size: buffer.byteLength,
      kind: check.kind,
      url: `/api/feedback/media/${key}`
    }
  }, 201);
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
  headers.set("cache-control", "public, max-age=31536000, immutable");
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

  // GET /api/feedback — public list
  if (path === "/api/feedback" && request.method === "GET") {
    const isAdmin = await isAdminRequest(request, env);
    if (!dbConfigured) {
      return jsonResponse({
        configured: false,
        storage: { db: false, r2: bucketConfigured, admin: adminConfigured },
        isAdmin,
        items: []
      });
    }

    await ensureSchema(env.DB);

    const typeFilter = url.searchParams.get("type") || "all";
    const statusFilter = url.searchParams.get("status") || "all";
    const pluginFilter = url.searchParams.get("plugin") || "all";

    const conditions = [];
    const binds = [];

    if (VALID_TYPES.has(typeFilter)) {
      conditions.push("type = ?");
      binds.push(typeFilter);
    }
    if (VALID_STATUSES.has(statusFilter)) {
      conditions.push("status = ?");
      binds.push(statusFilter);
    }
    if (VALID_PLUGIN_IDS.has(pluginFilter)) {
      conditions.push("plugin_id = ?");
      binds.push(pluginFilter);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const sql = `SELECT * FROM feedback_items ${where} ORDER BY created_at DESC LIMIT 100`;
    const stmt = binds.length > 0 ? env.DB.prepare(sql).bind(...binds) : env.DB.prepare(sql);
    const result = await stmt.all();
    const rows = Array.isArray(result && result.results) ? result.results : [];

    return jsonResponse({
      configured: true,
      storage: { db: true, r2: bucketConfigured, admin: adminConfigured },
      isAdmin,
      items: rows.map(serializeFeedbackRow)
    });
  }

  // POST /api/feedback — public submit bug or feature request
  if (path === "/api/feedback" && request.method === "POST") {
    if (!dbConfigured) {
      return jsonResponse({ error: "尚未绑定 D1 数据库（DB），请先在 Cloudflare 后台绑定" }, 503);
    }

    await ensureSchema(env.DB);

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

    const safeAttachments = [];
    for (const att of rawAttachments) {
      if (!att || typeof att.key !== "string" || !SAFE_MEDIA_KEY_RE.test(att.key) || att.key.includes("..")) {
        return jsonResponse({ error: "存在无效的附件标识" }, 400);
      }
      safeAttachments.push({
        key: att.key,
        name: String(att.name || "attachment").slice(0, 120),
        mime: String(att.mime || "application/octet-stream").slice(0, 80),
        size: Math.max(0, Math.min(MAX_FILE_BYTES, Number(att.size) || 0)),
        kind: ["image", "video", "file"].includes(att.kind) ? att.kind : "file"
      });
    }

    const id = randomId(type === "bug" ? "bug" : "feat");
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO feedback_items
        (id, type, plugin_id, title, description, plugin_version, device_env, contact, status, dev_note, attachments_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?, ?)`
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
      created_at: now,
      updated_at: now
    };

    return jsonResponse({ ok: true, item: serializeFeedbackRow(row) }, 201);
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

      const nextStatus = body.status !== undefined ? String(body.status).trim() : existing.status;
      if (!VALID_STATUSES.has(nextStatus)) {
        return jsonResponse({ error: "无效的审核状态" }, 400);
      }

      const nextDevNote =
        body.devNote !== undefined
          ? String(body.devNote || "").trim().slice(0, 2000)
          : existing.dev_note || "";
      const now = new Date().toISOString();

      await env.DB.prepare(
        "UPDATE feedback_items SET status = ?, dev_note = ?, updated_at = ? WHERE id = ?"
      )
        .bind(nextStatus, nextDevNote, now, id)
        .run();

      return jsonResponse({
        ok: true,
        item: serializeFeedbackRow({
          ...existing,
          status: nextStatus,
          dev_note: nextDevNote,
          updated_at: now
        })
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
