import test from "node:test";
import assert from "node:assert/strict";
import { feedbackTime, localDeadline, loadFeedback } from "../public/feedback-view.js";

test("one invalid review timestamp does not break the list or the deadline editor", () => {
  const valid = "2026-12-27T16:00:57.120Z";
  const times = [valid, "invalid", "", null, valid].map(feedbackTime);
  assert.match(times[0], /2026/);
  assert.deepEqual(times.slice(1, 4), Array(3).fill("时间未知"));
  assert.equal(times[4], times[0]);
  assert.equal(localDeadline("invalid"), "");
  assert.equal(new Date(localDeadline(valid)).getTime(), Date.parse(valid) - 57120);
});

test("developer list retries a transient failure once with the same filters and session", async () => {
  const url = "/api/feedback?type=bug";
  const data = { isAdmin: true, items: [{ id: "bug_1" }] };
  for (const first of [() => { throw new TypeError("offline"); }, () => new Response("", {status: 503}), () => new Response("{")]) {
    let attempts = 0;
    const result = await loadFeedback(url, async (path, options) => {
      assert.equal(path, url);
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.cache, "no-store");
      return ++attempts === 1 ? first() : Response.json(data);
    });
    assert.equal(attempts, 2);
    assert.deepEqual(result, data);
  }
});

test("persistent list failures report the cause and do not loop or simulate an empty list", async () => {
  for (const [status, count, message] of [[403, 1, /403/], [503, 2, /503/], [200, 2, /数据不完整/]]) {
    let attempts = 0;
    await assert.rejects(loadFeedback("/api/feedback", async () => {
      attempts++;
      return Response.json({}, { status });
    }), message);
    assert.equal(attempts, count);
  }
});
