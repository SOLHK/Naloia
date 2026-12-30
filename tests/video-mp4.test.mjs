import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { BlobSource, Input, MP4 } from "../public/vendor/mediabunny-1.66.8.min.js";

test("download worker writes playable MP4 tracks and never saves malformed TS", async t => {
  const messages = [];
  globalThis.self = {postMessage: message => messages.push(message)};
  t.after(() => { delete globalThis.self; });
  await import("../public/video-mp4.js");

  // Synthetic 64x64 blue H.264 frames and silent AAC.
  const bytes = await readFile(new URL("./fixtures/blue-silent.mpegts", import.meta.url));
  await self.onmessage({data: new Blob([bytes], {type:"video/mp2t"})});
  const {mp4} = messages.at(-1);
  assert.equal(mp4.type,"video/mp4");
  assert.equal(await mp4.slice(4,8).text(),"ftyp");
  const input = new Input({formats:[MP4],source:new BlobSource(mp4)});
  t.after(() => input.dispose());
  assert.equal(await (await input.getPrimaryVideoTrack()).getCodec(),"avc");
  assert.equal(await (await input.getPrimaryAudioTrack()).getCodec(),"aac");
  assert.ok(await input.computeDuration() > 0.2);

  messages.length = 0;
  await self.onmessage({data: new Blob([bytes.subarray(0,188)])});
  assert.ok(messages.at(-1).error);
  assert.ok(!messages.some(m => m.mp4));
});
