// Loaded only when a TS download is ready. Keep remuxing off the UI thread.
import { BlobSource, Conversion, Input, MPEG_TS, Mp4OutputFormat, Output, StreamTarget }
  from "./vendor/mediabunny-1.66.8.min.js";

self.onmessage = async ({data: source}) => {
  const input = new Input({formats: [MPEG_TS], source: new BlobSource(source)});
  try {
    // Regular MP4 needs a final write back to the mdat header. Blob slices
    // allow that patch without buffering a second full video in a typed array.
    let mp4 = new Blob([], {type: "video/mp4"});
    const target = new StreamTarget(new WritableStream({
      write({position, data}) {
        mp4 = new Blob([mp4.slice(0, position), data, mp4.slice(position + data.length)], {type: "video/mp4"});
      }
    }), {chunked: true, chunkSize: 2 * 1024 * 1024});
    const output = new Output({format: new Mp4OutputFormat({fastStart: false}), target});
    const job = await Conversion.init({
      input, output, tracks: "primary", copy: {mode: "forced"}, showWarnings: false
    });
    if (!job.isValid || job.discardedTracks.length || !job.utilizedTracks.some(track => track.type === "video")) {
      self.postMessage({error: "此视频的编码不支持无损转换为 MP4，未保存文件。"});
      return;
    }
    let last = -1;
    job.onProgress = value => {
      const progress = Math.floor(value * 100);
      if (progress !== last) self.postMessage({progress});
      last = progress;
    };
    await job.execute();
    self.postMessage({mp4});
  } catch {
    self.postMessage({error: "生成 MP4 失败，请检查视频分片是否完整或重新解析。"});
  } finally {
    input.dispose();
  }
};
