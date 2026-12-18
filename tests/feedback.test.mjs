import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectUploadFile,
  handleAdminAuth,
  handleUserAuth,
  handleFeedbackApi
} from "../src/feedback.js";

function createMockD1() {
  const rows = [];
  const users = [];
  const sessions = [];
  return {
    rows,
    users,
    sessions,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...params) {
          args = params;
          return stmt;
        },
        async run() {
          if (/^INSERT INTO feedback_items/i.test(sql)) {
            rows.push({
              id: args[0],
              type: args[1],
              plugin_id: args[2],
              title: args[3],
              description: args[4],
              plugin_version: args[5],
              device_env: args[6],
              contact: args[7],
              status: "pending",
              dev_note: "",
              review_json: "{}",
              attachments_json: args[8],
              user_id: args[9],
              author_name: args[10],
              tracking_code: args[11],
              dev_updated_at: "",
              user_seen_at: args[12],
              created_at: args[13],
              updated_at: args[14]
            });
          } else if (/^UPDATE feedback_items SET review_json/i.test(sql)) {
            const target = rows.find(r => r.id === args[4] && r.review_json === args[5]);
            if (target) Object.assign(target, {
              review_json: args[0], dev_note: args[1], dev_updated_at: args[2], updated_at: args[3]
            });
            return { meta: { changes: Number(Boolean(target)) } };
          } else if (/^UPDATE feedback_items SET attachments_json/i.test(sql)) {
            const target = rows.find(r => r.id === args[2] && r.user_id === args[3] && r.attachments_json === args[4]);
            if (target) Object.assign(target, { attachments_json: args[0], updated_at: args[1] });
            return { meta: { changes: Number(Boolean(target)) } };
          } else if (/^UPDATE feedback_items SET user_id =/i.test(sql)) {
            const target = rows.find((r) => r.id === args[2] && !r.user_id);
            if (target) {
              target.user_id = args[0];
              target.author_name = args[1];
            }
            return { meta: { changes: Number(Boolean(target)) } };
          } else if (/^UPDATE feedback_items SET user_seen_at = \? WHERE id = \? AND user_id = \?/i.test(sql)) {
            const target = rows.find((r) => r.id === args[1] && r.user_id === args[2]);
            if (target) {
              target.user_seen_at = args[0];
            }
          } else if (/^UPDATE feedback_items SET user_seen_at = \? WHERE user_id = \?/i.test(sql)) {
            for (const r of rows) {
              if (r.user_id === args[1]) r.user_seen_at = args[0];
            }
          } else if (/^DELETE FROM feedback_items/i.test(sql)) {
            const idx = rows.findIndex((r) => r.id === args[0]);
            if (idx >= 0) rows.splice(idx, 1);
          } else if (/^INSERT INTO users/i.test(sql)) {
            users.push({
              id: args[0],
              username: args[1],
              display_name: args[2],
              password_hash: args[3],
              password_salt: args[4],
              created_at: args[5],
              last_login_at: args[6]
            });
          } else if (/^UPDATE users SET last_login_at/i.test(sql)) {
            const u = users.find((x) => x.id === args[1]);
            if (u) u.last_login_at = args[0];
          } else if (/^INSERT INTO user_sessions/i.test(sql)) {
            sessions.push({
              token_hash: args[0],
              user_id: args[1],
              expires_at: args[2],
              created_at: args[3]
            });
          } else if (/^DELETE FROM user_sessions/i.test(sql)) {
            const idx = sessions.findIndex((s) => s.token_hash === args[0]);
            if (idx >= 0) sessions.splice(idx, 1);
          }
          return { success: true };
        },
        async first() {
          if (/FROM users WHERE username = \?/i.test(sql)) {
            return users.find((u) => u.username === args[0]) || null;
          }
          if (/FROM users WHERE id = \?/i.test(sql)) {
            return users.find((u) => u.id === args[0]) || null;
          }
          if (/FROM user_sessions WHERE token_hash = \?/i.test(sql)) {
            return sessions.find((s) => s.token_hash === args[0]) || null;
          }
          if (/FROM feedback_items WHERE tracking_code = \?/i.test(sql)) {
            return rows.find((r) => r.tracking_code === args[0]) || null;
          }
          if (/WHERE id = \?/i.test(sql)) {
            return rows.find((r) => r.id === args[0]) || null;
          }
          return rows[0] || null;
        },
        async all() {
          if (/^PRAGMA table_info/i.test(sql)) {
            return { results: [] };
          }
          if (/FROM feedback_items WHERE user_id = \?/i.test(sql) && !/ORDER BY/i.test(sql)) {
            return { results: rows.filter((r) => r.user_id === args[0]) };
          }
          let filtered = [...rows];
          let argIdx = 0;
          if (/user_id = \?/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => r.user_id === val);
          }
          if (/type = \?/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => r.type === val);
          }
          if (/json_extract\(review_json/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => (JSON.parse(r.review_json).status || r.status) === val);
          }
          if (/plugin_id = \?/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => r.plugin_id === val);
          }
          filtered.sort((a, b) => b.created_at.localeCompare(a.created_at));
          return { results: filtered };
        }
      };
      return stmt;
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
    async delete(key) {
      store.delete(key);
    }
  };
}

test("inspectUploadFile validates allowed screenshots, videos, logs, and blocks unsafe/oversize files", () => {
  assert.equal(inspectUploadFile("shot.png", "image/png", 1024).kind, "image");
  assert.equal(inspectUploadFile("clip.mov", "video/quicktime", 500000).kind, "video");
  assert.equal(inspectUploadFile("crash.ips", "application/octet-stream", 4096).kind, "file");
  assert.equal(inspectUploadFile("xss.svg", "image/svg+xml", 120).ok, false);
  assert.equal(inspectUploadFile("bad.html", "text/html", 120).ok, false);
  assert.equal(inspectUploadFile("huge.mp4", "video/mp4", 30 * 1024 * 1024).ok, false);
});

test("developer login issues signed HttpOnly cookie and gates PATCH/DELETE review actions", async () => {
  const env = {
    ADMIN_PASSWORD: "super-secret-dev-pass",
    DB: createMockD1(),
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

  // Public user submits a bug with the uploaded attachment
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
        attachments: [attachment]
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
      body: JSON.stringify({ status: "planned", devNote: "已复现，安排下个 test 版修复" })
    }),
    env
  );
  assert.equal(authPatch.status, 200);
  const patched = await authPatch.json();
  assert.equal(patched.item.status, "planned");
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
    DB: createMockD1(),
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
