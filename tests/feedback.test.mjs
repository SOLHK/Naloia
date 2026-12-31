import { crc32, deflateRawSync } from "node:zlib";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../src/worker.js";
import { ATTACHMENT_RETENTION_MS } from "../public/feedback-status.js";
import {
  inspectUploadFile,
  handleAdminAuth,
  handleUserAuth,
  handleFeedbackApi
} from "../src/feedback.js";

function createTestD1() {
  const sqlDb = new DatabaseSync(":memory:");
  for (const name of ["0001_feedback", "0002_user_accounts"]) {
    sqlDb.exec(readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), "utf8"));
  }
  return {
    sqlDb,
    prepare(sql) {
      const stmt = sqlDb.prepare(sql);
      let args = [];
      return {
        bind(...params) {
          args = params;
          return this;
        },
        async run() {
          return { meta: { changes: stmt.run(...args).changes } };
        },
        async first() {
          return stmt.get(...args) ?? null;
        },
        async all() {
          return { results: stmt.all(...args) };
        }
      };
    }
  };
}

function createMockR2() {
  const store = new Map();
  return {
    store,
    async put(key, buffer, opts = {}) {
      const bytes = new Uint8Array(buffer);
      store.set(key, {
        bytes,
        size: bytes.byteLength,
        httpMetadata: opts.httpMetadata || {},
        customMetadata: opts.customMetadata || {}
      });
    },
    async head(key) { return store.get(key) || null; },
    async get(key, opts = {}) {
      const entry = store.get(key);
      if (!entry) return null;
      const rangeHeader = opts && opts.range && typeof opts.range.get === "function"
        ? opts.range.get("range")
        : null;
      if (rangeHeader && /^bytes=(\d+)-(\d*)$/.test(rangeHeader)) {
        const [, s, e] = rangeHeader.match(/^bytes=(\d+)-(\d*)$/);
        const start = Number(s);
        const end = e ? Math.min(Number(e), entry.size - 1) : entry.size - 1;
        const slice = entry.bytes.slice(start, end + 1);
        return {
          body: slice,
          size: entry.size,
          range: { offset: start, length: slice.byteLength },
          httpMetadata: entry.httpMetadata,
          customMetadata: entry.customMetadata
        };
      }
      return {
        body: entry.bytes,
        size: entry.size,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata
      };
    },
    async delete(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) store.delete(key);
    }
  };
}

async function upload(env, name, content, type = "application/octet-stream", status = 201) {
  const fd = new FormData();
  fd.append("file", new File([content], name, { type }));
  const res = await worker.fetch(new Request("https://example.test/api/feedback/upload", {
    method: "POST", body: fd
  }), env);
  assert.equal(res.status, status);
  return res.json();
}

test("Bug intake checks uploaded bytes and R2 metadata before insertion, suggestions stay optional", async () => {
  const env = { DB: createTestD1(), FEEDBACK_BUCKET: createMockR2() };
  const submit = (attachments, type = "bug") => worker.fetch(new Request("https://example.test/api/feedback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type, pluginId: "general", title: "合成测试", description: "仅供测试的复现步骤", attachments })
  }), env);
  const reject = async (attachments, pattern = /诊断/) => {
    const response = await submit(attachments);
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, pattern);
  };
  await reject(undefined);
  await reject([]);
  await reject([{ name: "fake.log", diagnostic: true }], /附件凭证/);
  assert.match((await upload(env, "empty.log", "", "text/plain", 400)).error, /为空/);
  for (const args of [
    ["screen.png", "image", "image/png"], ["movie.mov", "video", "video/quicktime"],
    ["renamed.log", new Uint8Array([137, 80, 78, 71, 0])], ["empty.log", "   \n "],
    ["note.txt", "打不开，请帮忙看看"], ["fake.ips", "{}"], ["notes.zip", "PK"],
    ["fake.log", "12:00:01 ERROR synthetic", "image/jpeg"], ["report.json", '{"name":"test"}']
  ]) {
    const { attachment } = await upload(env, ...args);
    assert.equal(attachment.diagnostic, false);
    await reject([{ ...attachment, kind: "file", name: "fake.log", diagnostic: true }]);
  }
  assert.equal(env.DB.sqlDb.prepare("SELECT count(*) n FROM feedback_items").get().n, 0);
  assert.equal((await submit([], "feature")).status, 201);
  for (const [name, content] of [
    ["sample.LOG", "2026-01-02 10:15:12.010 [DYe] synthetic"],
    ["sample.txt", "[INFO] synthetic start\n[WARN] synthetic stop"],
    ["sample.json", '{"level":"debug","message":"synthetic"}'],
    ["sample.ips", '{"bug_type":"309","timestamp":"2026-01-02"}'],
    ["sample.crash", "Exception Type: EXC_BAD_ACCESS"]
  ]) {
    const { attachment } = await upload(env, name, content);
    assert.equal(attachment.diagnostic, true, name);
    await reject([{ ...attachment, uploadToken: "0".repeat(32) }], /附件凭证/);
    const res = await submit([{ key: attachment.key, uploadToken: attachment.uploadToken }]);
    assert.equal(res.status, 201);
    assert.doesNotMatch(await res.text(), /uploadToken|synthetic|EXC_BAD_ACCESS/);
    const entry = env.FEEDBACK_BUCKET.store.get(attachment.key);
    entry.size = 0;
    await reject([attachment]);
    entry.size = content.length;
    delete entry.customMetadata.diagnostic;
    await reject([attachment]);
  }
});

test("inspectUploadFile validates allowed screenshots, videos, logs, and blocks unsafe/oversize files", () => {
  assert.equal(inspectUploadFile("shot.png", "image/png", 1024).kind, "image");
  assert.equal(inspectUploadFile("clip.mov", "video/quicktime", 500000).kind, "video");
  assert.equal(inspectUploadFile("crash.ips", "application/octet-stream", 4096).kind, "file");
  assert.equal(inspectUploadFile("xss.svg", "image/svg+xml", 120).ok, false);
  assert.equal(inspectUploadFile("bad.html", "text/html", 120).ok, false);
  assert.equal(inspectUploadFile("huge.mp4", "video/mp4", 30 * 1024 * 1024).ok, false);
});

test("legacy statuses match the eight filters and only completed summaries are public", async () => {
  const env = { DB: createTestD1(), ADMIN_PASSWORD: "local-admin-test" };
  const login = await handleAdminAuth(new Request("https://straa.cn/api/admin/login", {
    method: "POST", body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  const admin = login.headers.get("set-cookie").split(";")[0];
  await handleFeedbackApi(new Request("https://straa.cn/api/feedback", { headers: { cookie: admin } }), env);
  const insert = env.DB.sqlDb.prepare(`
    INSERT INTO feedback_items (id, type, plugin_id, title, description, status, review_json, contact, created_at, updated_at)
    VALUES (?, 'bug', 'dye', '标题', '原始反馈内容', ?, ?, '仅提交者可见', '2026-12-01T12:00:00.000Z', '2026-12-01T12:00:00.000Z')
  `);
  const cases = [
    ["pending", "pending", "待审核"],
    ["need_info", "pending", "needs_info"],
    ["confirmed", "planned", ""],
    ["confirmed", "pending", "reproducing"],
    ["in_progress", "pending", "testing"],
    ["ready_for_release", "pending", "awaiting_release"],
    ["completed", "completed", ""],
    ["completed", "pending", "已修复 / 已上线"],
    ["rejected", "declined", ""],
    ["closed", "pending", "duplicate"],
    ["closed", "pending", "not_reproduced"],
    ["pending", "pending", "unknown"]
  ];
  for (const [i, [, column, status]] of cases.entries()) {
    insert.run(`old-${i}`, column, JSON.stringify({ status, history: [{ status: status || column }] }));
  }
  insert.run("malformed", "planned", "{");

  const request = async (suffix, cookie) => (await worker.fetch(new Request(`https://straa.cn/api/feedback${suffix}`, {
    headers: cookie ? { cookie } : {}
  }), env)).json();
  for (const [i, [status]] of cases.entries()) {
    const { items } = await request(`?status=${status}`, admin);
    const item = items.find(item => item.id === `old-${i}`);
    assert.equal(item.status, status);
    assert.equal(item.history[0].status, status);
  }
  assert.ok((await request("?status=confirmed", admin)).items.some(item => item.id === "malformed"));
  const { items: publicItems } = await request("?status=completed");
  assert.equal(publicItems.length, 2);
  for (const item of publicItems) {
    assert.equal(item.status, "completed");
    assert.equal(item.publicOnly, true);
    assert.equal(item.description, undefined);
    assert.equal(item.contact, undefined);
    assert.equal(item.attachments, undefined);
    assert.equal(item.history, undefined);
  }
  assert.deepEqual((await request("?status=confirmed")).items, []);
  const registered = await handleUserAuth(new Request("https://straa.cn/api/auth/register", {
    method: "POST", body: JSON.stringify({ username: "reader", password: "local-user-test" })
  }), env);
  const user = registered.headers.get("set-cookie").split(";")[0];
  assert.deepEqual((await request("", user)).items, publicItems);
  assert.deepEqual((await request("?scope=mine", user)).items, []);
  const patch = await handleFeedbackApi(new Request("https://straa.cn/api/feedback/old-6", {
    method: "PATCH", headers: { cookie: admin }, body: JSON.stringify({ status: "planned" })
  }), env);
  assert.equal(patch.status, 400);
});

async function createWorkbench() {
  const env = { DB: createTestD1(), ADMIN_PASSWORD: "test-admin" };
  const login = await handleAdminAuth(new Request("https://straa.cn/api/admin/login", {
    method: "POST", body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const request = async (suffix = "", review) => {
    const res = await handleFeedbackApi(new Request(`https://straa.cn/api/feedback${suffix}`, {
      headers: { cookie }, method: review ? "PATCH" : "GET", body: JSON.stringify(review)
    }), env);
    assert.equal(res.status, 200);
    return res.json();
  };
  await request();
  const insert = env.DB.sqlDb.prepare(`
    INSERT INTO feedback_items (id, type, plugin_id, title, description, status, review_json, created_at, updated_at)
    VALUES (?, 'bug', 'dye', '标题', '正文', ?, ?, ?, ?)
  `);
  const now = Date.now();
  function add(id, days, status = "pending", legacy = "pending") {
    const submitted = new Date(now - days * 86_400_000).toISOString();
    insert.run(id, legacy, JSON.stringify({ status }), submitted, submitted);
  }
  return { add, request, env };
}

test("workbench reviews prioritize pending, then requested details, then work in progress", async () => {
  const { add, request, env } = await createWorkbench();
  add("oldest", 14, "needs_info");
  add("middle", 5);
  add("new", 0);
  add("done", 2, "已修复");
  add("duplicate", 12, "duplicate");
  add("declined", 20, "", "declined");
  const order = async () => (await request()).items.map(item => item.id);
  const initial = ["middle", "new", "oldest", "done", "duplicate", "declined"];
  assert.deepEqual(await order(), initial);
  await request("/middle", { status: "in_progress", devNote: "正在排查" });
  await request("/new", { priority: "urgent" });
  assert.deepEqual(await order(), ["new", "oldest", "middle", "done", "duplicate", "declined"]);
  assert.deepEqual((await request()).items.map(item => item.openDays), [0, 14, 5, undefined, undefined, undefined]);

  await request("/middle", { status: "completed" });
  await request("/oldest", { status: "rejected" });
  await request("/duplicate", { status: "closed", devNote: "重复反馈" });
  assert.deepEqual(await order(), ["new", "done", "middle", "duplicate", "oldest", "declined"]);
  assert.deepEqual((await request("?status=completed")).items.map(item => item.id), ["done", "middle"]);
  await request("/oldest", { status: "confirmed" });
  assert.deepEqual(await order(), ["new", "oldest", "done", "middle", "duplicate", "declined"]);

  const publicList = await (await handleFeedbackApi(new Request("https://straa.cn/api/feedback"), env)).json();
  assert.deepEqual(publicList.items.map(item => item.id), ["middle", "done"]);
  assert.ok(publicList.items.every(item => item.publicOnly && !("openDays" in item)));
});

test("older confirmed tickets stay below pending and need-info tickets even after replying", async () => {
  const { add, request } = await createWorkbench();
  add("reviewed", 20, "", "planned");
  add("newer", 2, "待补充");
  add("waiting", 3, "needs_info");
  add("unseen", 1, "待审核");
  add("first", 5);
  const order = async () => (await request()).items.map(item => item.id);
  const before = ["first", "unseen", "waiting", "newer", "reviewed"];
  assert.deepEqual(await order(), before);
  await request("/reviewed", { devNote: "已复现" });
  assert.deepEqual(await order(), before);
  await request("/first", { status: "confirmed" });
  assert.deepEqual(await order(), ["unseen", "waiting", "newer", "reviewed", "first"]);
  await request("/unseen", { status: "confirmed" });
  assert.deepEqual(await order(), ["waiting", "newer", "reviewed", "first", "unseen"]);
});

test("workbench orders before the 100-item limit and pages tied submissions consistently", async () => {
  const { add, request } = await createWorkbench();
  add("forgotten", 30, "ready_for_release");
  add("done", 0, "completed");
  const ids = Array.from({ length: 100 }, (_, i) => `ticket-${String(i).padStart(2, "0")}`);
  for (const id of ids.toReversed()) add(id, 1);
  const first = await request();
  assert.equal(first.page, 1);
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 100);
  const second = await request("?page=2");
  assert.equal(second.page, 2);
  assert.equal(second.hasMore, false);
  assert.deepEqual([...first.items, ...second.items].map(item => item.id), [...ids, "forgotten", "done"]);
  const pending = await request("?type=bug&plugin=dye&status=pending&page=1.5");
  assert.equal(pending.page, 1);
  assert.equal(pending.hasMore, false);
  assert.deepEqual(pending.items.map(item => item.id), ids);
});

test("scheduled and confirmed manual cleanup expire attachments at the ten-day cutoff and preserve ticket data", async () => {
  const env = { DB: createTestD1(), FEEDBACK_BUCKET: createMockR2(), ADMIN_PASSWORD: "local-admin-test" };
  const login = await handleAdminAuth(new Request("https://straa.cn/api/admin/login", {
    method: "POST", body: JSON.stringify({ password: env.ADMIN_PASSWORD })
  }), env);
  const admin = login.headers.get("set-cookie").split(";")[0];
  await handleFeedbackApi(new Request("https://straa.cn/api/feedback", { headers: { cookie: admin } }), env);
  const now = Date.now() - 3_600_000;
  const cutoff = now - ATTACHMENT_RETENTION_MS;
  const key = filename => `uploads/2026-12/${filename}`;
  const log = key("report.log");
  const image = key("screenshot.jpg");
  const video = key("recording.mp4");
  const shared = key("shared.png");
  for (const object of [log, image, video, shared]) {
    await env.FEEDBACK_BUCKET.put(object, new Uint8Array([1]));
  }
  const insert = env.DB.sqlDb.prepare(`
    INSERT INTO feedback_items
      (id, type, plugin_id, title, description, status, review_json, dev_note, attachments_json, created_at, updated_at)
    VALUES (?, 'bug', 'dye', '保留标题', '保留文字', 'pending', '{"status":"closed"}', '保留备注', ?, ?, ?)
  `);
  const addTicket = (id, created, keys) => insert.run(id, JSON.stringify(keys.map(key => ({ key }))),
    new Date(created).toISOString(), new Date(created + 5_000).toISOString());
  addTicket("old", cutoff - 1, [log, image, video, shared]);
  addTicket("edge", cutoff, [shared]);
  addTicket("recent", now, []);
  const row = id => ({ ...env.DB.sqlDb.prepare("SELECT * FROM feedback_items WHERE id = ?").get(id) });
  const old = row("old");
  const edge = row("edge");

  const cleanup = (cookie, body) => worker.fetch(new Request("https://straa.cn/api/admin/feedback/cleanup", {
    method: "POST", headers: cookie ? { cookie } : {}, body: JSON.stringify(body)
  }), env);
  assert.equal((await cleanup("", { confirm: true })).status, 401);
  assert.equal((await cleanup(admin, { confirm: false })).status, 400);
  assert.equal(env.FEEDBACK_BUCKET.store.size, 4);

  await worker.scheduled({ scheduledTime: now }, env);
  assert.deepEqual(row("old"), { ...old, attachments_json: '[{"expired":true}]' });
  assert.deepEqual(row("edge"), edge);
  assert.deepEqual([...env.FEEDBACK_BUCKET.store.keys()], [shared]);
  const result = await worker.fetch(new Request("https://straa.cn/api/feedback", {
    headers: { cookie: admin }
  }), env);
  const item = (await result.json()).items.find(item => item.id === "old");
  assert.equal(item.attachmentsExpired, true);
  assert.deepEqual(item.attachments, []);
  assert.equal(item.status, "closed");
  assert.equal(item.devNote, "保留备注");

  const deletion = env.FEEDBACK_BUCKET.delete;
  env.FEEDBACK_BUCKET.delete = async () => { throw new Error("R2 unavailable"); };
  await assert.rejects(worker.scheduled({ scheduledTime: now + 1 }, env), /R2 unavailable/);
  assert.deepEqual(row("edge"), edge);
  const late = key("late.log");
  env.FEEDBACK_BUCKET.delete = async keys => {
    await deletion(keys);
    await env.FEEDBACK_BUCKET.put(late, new Uint8Array([1]));
    env.DB.sqlDb.prepare(
      "UPDATE feedback_items SET attachments_json = json_insert(attachments_json, '$[#]', json(?)) WHERE id = 'edge'"
    ).run(JSON.stringify({ key: late }));
  };
  assert.deepEqual(await (await cleanup(admin, { confirm: true })).json(), { ok: true, cleaned: 1 });
  assert.deepEqual(JSON.parse(row("edge").attachments_json), [{ key: late }, { expired: true }]);
  assert.deepEqual([...env.FEEDBACK_BUCKET.store.keys()], [late]);
  env.FEEDBACK_BUCKET.delete = deletion;
  assert.deepEqual(await (await cleanup(admin, { confirm: true })).json(), { ok: true, cleaned: 1 });
  assert.deepEqual(await (await cleanup(admin, { confirm: true })).json(), { ok: true, cleaned: 0 });
  assert.equal(env.FEEDBACK_BUCKET.store.size, 0);
  assert.equal(env.DB.sqlDb.prepare("SELECT COUNT(*) AS total FROM feedback_items").get().total, 3);
});

test("developer login issues signed HttpOnly cookie and gates PATCH/DELETE review actions", async () => {
  const env = {
    ADMIN_PASSWORD: "super-secret-dev-pass",
    DB: createTestD1(),
    FEEDBACK_BUCKET: createMockR2()
  };

  // Wrong password rejected
  const badLogin = await handleAdminAuth(
    new Request("https://straa.cn/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "wrong" })
    }),
    env
  );
  assert.equal(badLogin.status, 401);

  // Valid login succeeds with HttpOnly cookie
  const goodLogin = await handleAdminAuth(
    new Request("https://straa.cn/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "super-secret-dev-pass" })
    }),
    env
  );
  assert.equal(goodLogin.status, 200);
  const setCookie = goodLogin.headers.get("set-cookie") || "";
  assert.match(setCookie, /naloia_admin=/);
  assert.match(setCookie, /HttpOnly/);
  const cookiePair = setCookie.split(";")[0];

  // Upload a screenshot + log file via FormData
  const fd = new FormData();
  fd.append("file", new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "bug-shot.png", { type: "image/png" }));
  const uploadRes = await handleFeedbackApi(
    new Request("https://straa.cn/api/feedback/upload", { method: "POST", body: fd }),
    env
  );
  assert.equal(uploadRes.status, 201);
  const { attachment } = await uploadRes.json();
  assert.equal(attachment.kind, "image");

  const log = await upload(env, "layout.log", "12:01:23 [INFO] synthetic layout");
  const createRes = await handleFeedbackApi(
    new Request("https://straa.cn/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "bug",
        pluginId: "dye",
        title: "快速上滑时底栏偶发闪烁",
        description: "在抖音 41.5 开启液态底栏后连续快速滑动偶尔闪烁一次。",
        pluginVersion: "Dye_2.7.8",
        deviceEnv: "iOS 26.2 · 巨魔注入",
        attachments: [attachment, log.attachment]
      })
    }),
    env
  );
  assert.equal(createRes.status, 201);
  const { item } = await createRes.json();
  assert.equal(item.status, "pending");

  const anonymousMedia = await handleFeedbackApi(new Request(`https://straa.cn${item.attachments[0].url}`), env);
  assert.equal(anonymousMedia.status, 404);
  assert.equal((await (await handleFeedbackApi(new Request("https://straa.cn/api/feedback?scope=all"), env)).json()).items.length, 0);
  // Media fetch supports Range requests (206) for video/image streaming
  const rangeRes = await handleFeedbackApi(
    new Request(`https://straa.cn${item.attachments[0].url}`, { headers: { cookie: cookiePair, range: "bytes=0-3" } }),
    env
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("content-range"), "bytes 0-3/8");

  // Unauthenticated user CANNOT review (401)
  const unauthPatch = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "planned", devNote: "已确认" })
    }),
    env
  );
  assert.equal(unauthPatch.status, 401);

  // Authenticated developer CAN review and change status
  const authPatch = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/${item.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: cookiePair },
      body: JSON.stringify({ status: "confirmed", devNote: "已复现，安排下个 test 版修复" })
    }),
    env
  );
  assert.equal(authPatch.status, 200);
  const patched = await authPatch.json();
  assert.equal(patched.item.status, "confirmed");
  assert.equal(patched.item.devNote, "已复现，安排下个 test 版修复");

  // Authenticated developer CAN delete and clean up R2 attachment
  const delRes = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/${item.id}`, {
      method: "DELETE",
      headers: { cookie: cookiePair }
    }),
    env
  );
  assert.equal(delRes.status, 200);
  assert.equal(env.FEEDBACK_BUCKET.store.size, 0);
});

test("user registration, optional anonymous submission claim, and developer update unread tracking", async () => {
  const env = {
    ADMIN_PASSWORD: "dev-password-123",
    DB: createTestD1(),
    FEEDBACK_BUCKET: createMockR2()
  };

  // 1. Anonymous user submits a feature request without logging in
  const anonRes = await handleFeedbackApi(
    new Request("https://straa.cn/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "feature",
        pluginId: "wechatstyle",
        title: "支持自定义底栏模糊强度",
        description: "希望能手动调节底栏液态玻璃的透明度和模糊半径。"
      })
    }),
    env
  );
  assert.equal(anonRes.status, 201);
  const anonJson = await anonRes.json();
  const anonItem = anonJson.item;
  assert.match(anonItem.trackingCode, /^NL-[A-Z0-9]{12}$/);
  assert.equal(anonItem.authorName, "匿名用户");

  // 2. Public lookup by tracking code works without login
  const trackRes = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/track?code=${anonItem.trackingCode}`),
    env
  );
  assert.equal(trackRes.status, 200);
  const trackJson = await trackRes.json();
  assert.equal(trackJson.item.id, anonItem.id);

  // 3. User registers and claims the anonymous submission automatically
  const regRes = await handleUserAuth(
    new Request("https://straa.cn/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        displayName: "Alice",
        password: "user-pass-123",
        claimTrackingCodes: [anonItem.trackingCode]
      })
    }),
    env
  );
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  assert.equal(regJson.user.username, "alice");
  assert.equal(regJson.claimedCount, 1);
  const userCookie = (regRes.headers.get("set-cookie") || "").split(";")[0];
  assert.match(userCookie, /^naloia_user=/);

  // 4. Developer logs in and updates status + reply on the claimed item
  const adminLogin = await handleAdminAuth(
    new Request("https://straa.cn/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "dev-password-123" })
    }),
    env
  );
  const adminCookie = (adminLogin.headers.get("set-cookie") || "").split(";")[0];

  const patchRes = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/${anonItem.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie: adminCookie },
      body: JSON.stringify({ status: "in_progress", devNote: "已在 test 分支开始适配" })
    }),
    env
  );
  assert.equal(patchRes.status, 200);

  // 5. Logged-in user fetches their submissions and sees unread update notification
  const mineRes = await handleFeedbackApi(
    new Request("https://straa.cn/api/feedback?scope=mine", {
      headers: { cookie: userCookie }
    }),
    env
  );
  assert.equal(mineRes.status, 200);
  const mineJson = await mineRes.json();
  assert.equal(mineJson.user.username, "alice");
  assert.equal(mineJson.myStats.total, 1);
  assert.equal(mineJson.myStats.unread, 1);
  assert.equal(mineJson.items.length, 1);
  assert.equal(mineJson.items[0].isMine, true);
  assert.equal(mineJson.items[0].hasUpdate, true);
  assert.equal(mineJson.items[0].status, "in_progress");

  // 6. User opens item / marks it seen -> unread becomes 0
  const seenRes = await handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback/${anonItem.id}/seen`, {
      method: "POST",
      headers: { cookie: userCookie }
    }),
    env
  );
  assert.equal(seenRes.status, 200);

  const afterSeenRes = await handleFeedbackApi(
    new Request("https://straa.cn/api/feedback?scope=mine", {
      headers: { cookie: userCookie }
    }),
    env
  );
  const afterSeenJson = await afterSeenRes.json();
  assert.equal(afterSeenJson.myStats.unread, 0);
  assert.equal(afterSeenJson.items[0].hasUpdate, false);

  const request = (suffix, cookie, method = "GET", body) => handleFeedbackApi(
    new Request(`https://straa.cn/api/feedback${suffix}`, {
      method, headers: { cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    }), env
  );
  const other = await handleUserAuth(new Request("https://straa.cn/api/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "bob", password: "user-pass-123" })
  }), env);
  const otherCookie = other.headers.get("set-cookie").split(";")[0];
  assert.deepEqual((await (await request("?scope=all", otherCookie)).json()).items, []);
  assert.equal((await request(`/track?code=${anonItem.trackingCode}`, otherCookie)).status, 404);

  const deadline = "2027-02-02T08:30:00.000Z";
  assert.equal((await request(`/${anonItem.id}`, adminCookie, "PATCH", { priority: "urgent", deadline })).status, 200);
  const urgent = (await (await request("", userCookie)).json()).items[0];
  assert.equal(urgent.status, "in_progress");
  assert.equal(urgent.priority, "urgent");
  assert.equal(urgent.deadline, deadline);
  assert.equal(urgent.hasUpdate, true);
  assert.equal(urgent.history.length, 2);
  await request(`/${anonItem.id}`, adminCookie, "PATCH", {
    status: "rejected", rejectionReason: "当前反馈缺少可复现步骤"
  });
  const rejected = (await (await request("?status=rejected", userCookie)).json()).items[0];
  assert.equal(rejected.rejectionReason, "当前反馈缺少可复现步骤");
  assert.equal(rejected.history.length, 3);
  assert.equal(rejected.history.at(-1).at, rejected.devUpdatedAt);

  const fd = new FormData();
  fd.append("file", new File(["test log"], "playback.log", { type: "text/plain" }));
  const log = (await (await handleFeedbackApi(new Request("https://straa.cn/api/feedback/upload", {
    method: "POST", body: fd
  }), env)).json()).attachment;
  const uploadPath = `/${anonItem.id}/attachments`;
  assert.equal((await request(uploadPath, otherCookie, "POST", { attachments: [log] })).status, 404);
  assert.equal((await request(uploadPath, userCookie, "POST", { attachments: [{ key: log.key }] })).status, 400);
  const supplemented = (await (await request(uploadPath, userCookie, "POST", { attachments: [log] })).json()).item;
  assert.equal(supplemented.id, anonItem.id);
  assert.equal(supplemented.attachments.length, 1);
  assert.equal(supplemented.attachments[0].uploadToken, undefined);
  assert.equal((await request(uploadPath, userCookie, "POST", { attachments: [log] })).status, 200);
  const mediaPath = supplemented.attachments[0].url.slice("/api/feedback".length);
  assert.equal((await request(mediaPath, userCookie)).status, 200);
  assert.equal((await request(mediaPath, otherCookie)).status, 404);

  // 7. Logout clears session and wrong password fails
  const logoutRes = await handleUserAuth(
    new Request("https://straa.cn/api/auth/logout", {
      method: "POST",
      headers: { cookie: userCookie }
    }),
    env
  );
  assert.equal(logoutRes.status, 200);

  const badLogin = await handleUserAuth(
    new Request("https://straa.cn/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "wrong-password" })
    }),
    env
  );
  assert.equal(badLogin.status, 401);

  const goodLogin = await handleUserAuth(
    new Request("https://straa.cn/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "user-pass-123" })
    }),
    env
  );
  assert.equal(goodLogin.status, 200);
});

const ts = 1730000000;
const dyeSession = { schemaVersion: "dykiller.debug-session.v2", journalStatus: "recording",
  currentSession: { sessionID: "synthetic" }, previousSessions: [], metricKitCrashes: [] };
const wechatText = "WeChatStyle 1.2.3\r\nWeChat 8.0.1 (123)\r\niOS 18\r\nExported synthetic\r\n\r\nCurrent session\r\n[2026-01-01 12:13:14.123 +0800] refreshRate export setting=1";
const honggo = { schema: 2, plugin: "Honggo", version: "1.0.0", sessions: [{ session: "test", startedAt: ts }],
  events: [{ time: ts, event: "scene.capture", session: "test", fields: {} }] };

test("synthetic plugin exports, legacy records, Unicode and Apple reports qualify by content", async () => {
  const env = { FEEDBACK_BUCKET: createMockR2() };
  for (const [name, bytes, mime] of [
    ["crash-session.json", JSON.stringify(dyeSession)],
    ["previous-session-diagnostics.json", JSON.stringify({schemaVersion:"dykiller.previous-session-diagnostics.v1",retainedSessions:1,sessions:[{sessionID:"synthetic"}]})],
    ["network.JSONL", JSON.stringify({ ts, method: "GET", category: "test", status: 200 }), "application/jsonl"],
    ["interaction-animations.ndjson", '\uFEFF' + [{ ts, domain:"ui",event:"open" },{ts,event:"close"}].map(r=>JSON.stringify(r)).join("\n"),"application/x-ndjson"],
    ["frame-trace.jsonl", JSON.stringify({ ts, seq: 2, mediaTs: 12, dtMs: 16, expectedMs: 16 })],
    ["hitches-stalls.jsonl", JSON.stringify({ ts, kind:"main_thread_stall",tier:"freeze_250ms" })],
    ["Honggo-log-0000000001-test.json", JSON.stringify({...honggo,events:undefined,snapshot:"x".repeat(140000)}).slice(0,-1)+',"events":'+JSON.stringify(honggo.events)+'}',"application/json"],
    ["legacy.json", JSON.stringify(honggo.events)],
    ["load-diagnostics.json",JSON.stringify({sessionId:"synthetic",startedAt:ts,stages:[{stage:"load",time:ts}]})],
    ["legacy-fqx.json",JSON.stringify({pluginVersion:"1.0.0",recordCount:1,entries:[{timestamp:ts,sequence:1,stage:"send"}]})],
    ["freeze-snapshots.json",JSON.stringify([{sessionID:"synthetic",capturedAt:ts,stallDelayMs:350,mainThreadBacktrace:[]}])],
    ["番茄 诊断 (1).JSON", JSON.stringify({recordCount:1,diagnosticsHub:{hubVersion:2},entries:[
      {timestamp:ts,hubSeq:1,sessionId:"synthetic",category:"test",event:"test",data:{}}]},null,2)],
    ["WeChatStyle-1.2.3-test.txt", wechatText, "text/plain"],
    ["WeChatStyle-legacy.txt", Buffer.from("\uFEFF"+wechatText,"utf16le")],
    ["WeChatStyle-legacy.txt", Buffer.from("\uFEFF"+wechatText,"utf16le").swap16()],
    ["日志", Buffer.from(wechatText,"utf16le"), "application/octet-stream"],
    ["报告.. (1).ips.synced", '\uFEFF{"bug_type":"309","timestamp":"2026-01-01"}\n{\n "threads":[]\n}'],
    ["报告.crash","Incident Identifier: SAMPLE\nThread 1 Crashed:\n0  Synthetic 0x000000"]
  ]) {
    const { attachment } = await upload(env,name,bytes,mime);
    assert.equal(attachment.diagnosticStatus,"verified", name);
    assert.ok(!attachment.key.includes(".."));
    assert.equal(attachment.diagnostic,true);
  }
});

// Minimal ZIP32 with raw DEFLATE, matching the DYe writer. No real archives or log files.
function dyeZip(session, declaredSize) {
  const files = [["diagnostics/crash-session.json",session],["manifest.json",{schemaVersion:"dykiller.debug.v3",pluginName:"Dye",dykillerVersion:"1.0.0"}]];
  const locals = [], directory = [];
  let offset = 0;
  for (const [path,obj] of files) {
    const raw = Buffer.from(JSON.stringify(obj)), data = deflateRawSync(raw);
    const local = Buffer.alloc(30 + path.length);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(0x800,6);
    local.writeUInt16LE(8,8);
    local.writeUInt32LE(crc32(raw),14);
    local.writeUInt32LE(data.length,18);
    local.writeUInt32LE(declaredSize ?? raw.length,22);
    local.writeUInt16LE(path.length,26);
    local.write(path,30);
    const entry = Buffer.alloc(46 + path.length);
    entry.writeUInt32LE(0x02014b50);
    local.copy(entry,6,4,30);
    entry.writeUInt32LE(offset,42);
    entry.write(path,46);
    directory.push(entry);
    locals.push(local,data);
    offset += local.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length,8);
  end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(Buffer.concat(directory).length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,...directory,end]);
}

test("review-only samples survive upload and submit without trusting the client or leaking bytes", async () => {
  const env = { DB: createTestD1(), FEEDBACK_BUCKET: createMockR2() };
  const submit = attachments => worker.fetch(new Request("https://example.test/api/feedback", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ type:"bug",pluginId:"dye",title:"测试记录",description:"合成测试反馈",attachments })
  }),env);
  for (const [name,bytes] of [
    ["Dye-Debug-test.zip",dyeZip(dyeSession)],
    ["legacy.log","2026-01-01 10:00:01 +0800 synthetic start\n2026-01-01 10:00:02 +0800 synthetic stop"],
    ["partial.json",'{"entries":[{"timestamp":1730000000,"event":"synthetic"'],
    ["legacy.json",JSON.stringify({records:[{date:ts,action:"synthetic"}]})],
    ["old.log",Buffer.concat([Buffer.from(wechatText),Buffer.from([0xff])])],
    ["large.json",JSON.stringify({snapshot:"x".repeat(350000),events:honggo.events})],
    ["damaged.jsonl",JSON.stringify({ts,event:"synthetic"})+"\n{"]]) {
    const { attachment } = await upload(env,name,bytes);
    assert.equal(attachment.diagnosticStatus,"review",name);
    assert.equal(attachment.diagnostic,false);
    const res = await submit([{...attachment,diagnostic:true,diagnosticStatus:"verified"}]);
    assert.equal(res.status,201);
    const {item} = await res.json();
    assert.equal(item.logReview,true);
    assert.equal(item.status,"pending");
    assert.equal(item.attachments[0].diagnostic,false);
    assert.doesNotMatch(JSON.stringify(item),/synthetic|uploadToken/);
    const entry = env.FEEDBACK_BUCKET.store.get(attachment.key);
    entry.size = 0;
    assert.equal((await submit([attachment])).status,400);
  }
  for (const [name,bytes,reason] of [
    ["fake.log","[DYe] test\n[Honggo] test",/没有有效/],
    ["fake.json",'{"diagnostic":true,"diagnosticStatus":"review"}',/没有有效/],
    ["fake.ips",'{"bug_type":false,"os_version":true}',/没有有效/],
    ["fake.json",'{"schemaVersion":"dykiller.debug-session.v2"}',/没有有效/],
    ["renamed.log","GIF89a\n12:00:00 INFO synthetic",/图片/],
    ["broken.json","{bad json",/完整/],["broken.log",new Uint8Array([0xfe,0xfc]),/编码/],
    ["blank.log","\uFEFF  \r\n",/为空/],
    ["fake.zip",dyeZip({diagnostic:true}),/解压/],
    ["truncated.zip",dyeZip(dyeSession).subarray(0,90),/解压/],
    ["oversize.zip",dyeZip(dyeSession,42),/解压/]
  ]) {
    const {attachment} = await upload(env,name,bytes);
    const res = await submit([{...attachment,diagnosticStatus:"review",diagnostic:true}]);
    assert.equal(res.status,400,name);
    assert.match((await res.json()).error,reason,name);
  }
});
