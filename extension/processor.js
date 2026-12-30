import { filename } from "./filename.js";
import { RequestRestricted, getStreams, mediaUrl } from "./bilibili.js";
import { FFmpeg, FFFSType } from "./vendor/ffmpeg/index.js";

const jobs = new Map();
const pending = [];
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const engine = new FFmpeg();
let pumping = false;
let idleTimer;
let conversionProgress;

function send(kind, details) {
  return chrome.runtime.sendMessage({ target: "background", kind, ...details }).then(result => {
    if (!result || result.error) throw new Error(result?.error || "无法连接下载管理器。");
    return result;
  });
}

function snapshot(job) {
  return {
    format: job.format,
    done: !job.active,
    items: job.items.map(({ cid, page, title, phase, text, progress }) =>
      ({ cid, page, title, phase, text, progress }))
  };
}

function publish(job) {
  void send("UPDATE", {
    tabId: job.tabId, videoId: job.videoId, state: snapshot(job)
  }).catch(() => {});
}

function setStage(job, item, phase, text, progress = 0) {
  item.phase = phase;
  item.text = text;
  item.progress = progress;
  publish(job);
}

async function downloadTrack(urls, onProgress) {
  const limit = 2 * 1024 ** 3;
  let failure;
  for (const url of urls) {
    try {
      const controller = new AbortController();
      let timer;
      const extendTimeout = () => {
        clearTimeout(timer);
        timer = setTimeout(() => controller.abort(), 30000);
      };
      extendTimeout();
      try {
        const blobs = [];
        let offset = 0;
        let fileSize = 0;
        let updated = 0;
        do {
          extendTimeout();
          const response = await fetch(url, {
            credentials: "omit", signal: controller.signal, headers: { Range: `bytes=${offset}-` }
          });
          if (![200, 206].includes(response.status) || !response.body || !mediaUrl(response.url)) {
            await response.body?.cancel();
            throw new Error(`视频服务器返回 HTTP ${response.status}。`);
          }
          const type = response.headers.get("content-type") || "";
          if (/^(text\/|application\/(json|xml))/i.test(type)) {
            await response.body.cancel();
            throw new Error("视频服务器返回了网页或错误信息。");
          }
          const size = Number(response.headers.get("content-length")) || 0;
          let expected = 0;
          if (response.status === 206) {
            const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("content-range") || "");
            if (range) {
              const [, start, end, total] = range.map(Number);
              if (start === offset && end >= start && end < total && (!fileSize || fileSize === total)) {
                fileSize = total;
                expected = end - start + 1;
              }
            }
            if (!expected) {
              await response.body.cancel();
              throw new Error("视频服务器返回了无效的分段。");
            }
          } else if (offset) {
            // A server may start ignoring Range. Its full response supersedes the partial data.
            blobs.length = 0;
            offset = 0;
          }
          if (response.status === 200) fileSize = size;
          if (fileSize >= limit) {
            await response.body.cancel();
            throw new Error("此分 P 的文件超过浏览器转码上限。");
          }
          let received = offset;
          const meter = new TransformStream({
            transform(chunk, stream) {
              extendTimeout();
              received += chunk.byteLength;
              if (received >= limit) throw new Error("此分 P 的文件超过浏览器转码上限。");
              const now = performance.now();
              if (now - updated >= 350) {
                updated = now;
                onProgress(received, fileSize);
              }
              stream.enqueue(chunk);
            }
          });
          const blob = await new Response(response.body.pipeThrough(meter)).blob();
          if (!blob.size || (expected && blob.size !== expected)) {
            throw new Error("视频服务器返回的媒体数据不完整。");
          }
          blobs.push(blob);
          offset += blob.size;
        } while (offset < fileSize);
        return blobs.length === 1 ? blobs[0] : new Blob(blobs);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      failure = error;
    }
  }
  if (failure?.name === "AbortError" || failure instanceof TypeError) {
    throw new Error("从视频服务器接收数据失败，请稍后重试。");
  }
  throw failure ?? new Error("找不到可用的视频服务器。");
}

engine.on("progress", ({ progress }) => {
  if (Number.isFinite(progress)) conversionProgress?.(Math.min(0.99, Math.max(0, progress)));
});

async function runConversion(files, format, onProgress) {
  if (!engine.loaded) {
    await engine.load({
      coreURL: chrome.runtime.getURL("vendor/core/ffmpeg-core.js"),
      wasmURL: chrome.runtime.getURL("vendor/core/ffmpeg-core.wasm")
    });
  }
  const output = format === "mp3" ? "/output.mp3" : "/output.mp4";
  const inputDir = "/inputs";
  const inputs = files.map((file, index) => new File([file.blob], `input-${index}.mp4`));
  let mounted = false;
  let created = false;
  let concat = false;
  let submitted = false;
  try {
    await engine.createDir(inputDir);
    created = true;
    await engine.mount(FFFSType.WORKERFS, { files: inputs }, inputDir);
    mounted = true;
    const first = `${inputDir}/${inputs[0].name}`;
    const args = ["-loglevel", "error"];
    if (files[0].kind === "combined" && inputs.length > 1) {
      const list = inputs.map(file => `file '${inputDir}/${file.name}'`).join("\n");
      await engine.writeFile("/inputs.txt", new TextEncoder().encode(list));
      concat = true;
      args.push("-f", "concat", "-safe", "0", "-i", "/inputs.txt");
    } else {
      args.push("-i", first);
      if (inputs.length > 1) args.push("-i", `${inputDir}/${inputs[1].name}`);
    }
    if (format === "mp3") {
      args.push("-map", "0:a:0", "-vn", "-c:a", "libmp3lame", "-q:a", "2");
    } else {
      args.push("-map", "0:v:0", "-map", inputs.length > 1 && files[1].kind === "audio"
        ? "1:a:0" : "0:a:0?", "-c", "copy", "-movflags", "+faststart");
    }
    let previous = 0;
    conversionProgress = progress => {
      const now = performance.now();
      if (now - previous < 350) return;
      previous = now;
      onProgress(progress);
    };
    submitted = true;
    const code = await engine.exec([...args, output]);
    if (code !== 0) throw new Error(format === "mp3" ? "此分 P 的音轨无法转为 MP3。" : "此分 P 的音视频合并失败。");
    const result = await engine.readFile(output);
    if (!result.byteLength) throw new Error("本地转换未生成文件。");
    return new Blob([result], { type: format === "mp3" ? "audio/mpeg" : "video/mp4" });
  } finally {
    conversionProgress = null;
    if (submitted) await engine.deleteFile(output).catch(() => {});
    if (concat) await engine.deleteFile("/inputs.txt").catch(() => {});
    if (mounted) await engine.unmount(inputDir).catch(() => {});
    if (created) {
      await engine.deleteDir(inputDir).catch(() => engine.terminate());
    }
  }
}

async function save(blob, path) {
  const url = URL.createObjectURL(blob);
  try {
    const { id } = await send("SAVE", { url, filename: path });
    while (true) {
      const { download } = await send("DOWNLOAD_STATE", { id });
      if (!download) throw new Error("下载已从浏览器记录中移除。");
      if (download.state === "complete") return download.name;
      if (download.state === "interrupted") {
        if (download.error === "USER_CANCELED") throw new Error("下载已取消。");
        throw new Error("浏览器未能保存文件，请检查下载记录。");
      }
      await delay(800);
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function processPart(job, item) {
  const { format, video } = job;
  setStage(job, item, "working", "读取播放地址");
  const { tracks } = await getStreams(video.bvid, item.cid, format);
  const files = [];
  for (const [index, track] of tracks.entries()) {
    const label = { video: "下载画面", audio: "下载音轨", combined: "下载媒体" }[track.kind];
    const base = Math.round(8 + (index / tracks.length) * 69);
    setStage(job, item, "working", label, base);
    const blob = await downloadTrack(track.urls, (bytes, total) => {
      const received = `${(bytes / 1024 ** 2).toFixed(1)} MB`;
      const progress = total ? Math.min(1, bytes / total) : 0;
      setStage(job, item, "working", `${label} · ${received}`,
        Math.round(base + progress * 69 / tracks.length));
    });
    files.push({ kind: track.kind, blob });
  }
  const label = format === "mp3" ? "转换为 MP3" : "合并音视频";
  setStage(job, item, "working", label, 78);
  let blob;
  try {
    blob = await runConversion(files, format, progress => {
      setStage(job, item, "working", label, Math.round(78 + progress * 19));
    });
  } catch (error) {
    engine.terminate();
    if (error.message?.startsWith("此分 P") || error.message?.startsWith("本地转换")) throw error;
    throw new Error("浏览器未能完成本地转换。长视频可尝试较低画质。");
  }
  files.length = 0;
  setStage(job, item, "working", "保存文件", 98);
  const path = filename(video, item, format);
  const actual = await save(blob, path);
  const expected = path.split("/").pop();
  const note = actual && !actual.startsWith(expected.slice(0, -4))
    ? "浏览器更改了文件名，建议改为 " + expected : "";
  setStage(job, item, "complete", ["已保存", actual, note].filter(Boolean).join(" · "), 100);
}

async function pump() {
  if (pumping) return;
  pumping = true;
  clearTimeout(idleTimer);
  while (pending.length) {
    const job = pending.shift();
    for (const item of job.items) {
      try {
        await processPart(job, item);
      } catch (error) {
        if (error instanceof RequestRestricted) {
          for (const remaining of job.items) {
            if (remaining.phase === "waiting") {
              remaining.phase = "failed";
              remaining.text = "请求受限，未尝试。恢复后可点「仅选失败项」重试。";
            }
          }
          setStage(job, item, "failed", error.message);
          break;
        }
        setStage(job, item, "failed", error.message || "下载失败。");
      }
    }
    job.active = false;
    publish(job);
  }
  pumping = false;
  idleTimer = setTimeout(() => engine.terminate(), 45000);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "processor" || sender.id !== chrome.runtime.id || sender.tab) return;
  const key = `${message.tabId}:${message.videoId}`;
  const existing = jobs.get(key);
  if (message.kind === "STATUS") {
    sendResponse({ state: existing ? snapshot(existing) : null });
  }
  if (message.kind !== "START") return;
  if (existing?.active) {
    sendResponse({ error: "此视频已有一批下载正在进行。", state: snapshot(existing) });
    return;
  }
  for (const [oldKey, job] of jobs) {
    if (jobs.size < 24) break;
    if (!job.active) jobs.delete(oldKey);
  }
  const job = {
    tabId: message.tabId, videoId: message.videoId, video: message.video,
    format: message.format, active: true,
    items: message.parts.map(part => ({ ...part, phase: "waiting", text: "排队中", progress: 0 }))
  };
  jobs.set(key, job);
  pending.push(job);
  sendResponse({ state: snapshot(job) });
  void pump();
});
