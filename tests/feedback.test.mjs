import test from "node:test";
import assert from "node:assert/strict";
import {
  inspectUploadFile,
  handleAdminAuth,
  handleFeedbackApi
} from "../src/feedback.js";

function createMockD1() {
  const rows = [];
  return {
    rows,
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
              attachments_json: args[8],
              created_at: args[9],
              updated_at: args[10]
            });
          } else if (/^UPDATE feedback_items/i.test(sql)) {
            const target = rows.find((r) => r.id === args[3]);
            if (target) {
              target.status = args[0];
              target.dev_note = args[1];
              target.updated_at = args[2];
            }
          } else if (/^DELETE FROM feedback_items/i.test(sql)) {
            const idx = rows.findIndex((r) => r.id === args[0]);
            if (idx >= 0) rows.splice(idx, 1);
          }
          return { success: true };
        },
        async first() {
          if (/WHERE id = \?/i.test(sql)) {
            return rows.find((r) => r.id === args[0]) || null;
          }
          return rows[0] || null;
        },
        async all() {
          let filtered = [...rows];
          let argIdx = 0;
          if (/type = \?/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => r.type === val);
          }
          if (/status = \?/i.test(sql)) {
            const val = args[argIdx++];
            filtered = filtered.filter((r) => r.status === val);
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

  // Media fetch supports Range requests (206) for video/image streaming
  const rangeRes = await handleFeedbackApi(
    new Request(`https://straa.cn${attachment.url}`, { headers: { range: "bytes=0-3" } }),
    env
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("content-range"), "bytes 0-3/8");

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
