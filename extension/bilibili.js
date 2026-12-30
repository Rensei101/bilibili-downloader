import { md5 } from "./md5.js";

export const SITE = "https://www.bilibili.com";
export const MEDIA_DOMAINS = [
  "bilivideo.com", "bilivideo.cn", "biliapi.net", "biliapi.com",
  "hdslb.com", "edge.mountaintoys.cn", "upos-hz-mirrorakam.akamaized.net"
];
export const FORMATS = Object.freeze({ "1080p": 80, "720p": 64, "480p": 32, mp3: 32 });
const API = "https://api.bilibili.com";
const WBI_ORDER = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13
];

let wbiKey;
let wbiExpires = 0;
let pendingKey;

export function videoFromUrl(value) {
  try {
    const url = new URL(value);
    if (url.origin !== SITE) return null;
    return /^\/video\/(BV[0-9A-Za-z]{10}|av\d+)\/?$/i.exec(url.pathname)?.[1] ?? null;
  } catch {
    return null;
  }
}

export function mediaUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value, SITE);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) {
      return null;
    }
    if (!MEDIA_DOMAINS.some(domain => url.hostname === domain || url.hostname.endsWith("." + domain))) {
      return null;
    }
    url.protocol = "https:";
    return url.href;
  } catch {
    return null;
  }
}

export class RequestRestricted extends Error {}

async function apiPayload(path, query = {}) {
  const url = new URL(path, API);
  url.search = new URLSearchParams(query);
  let response;
  try {
    response = await fetch(url, {
      credentials: "include", redirect: "error", signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new Error("无法连接 B 站。请检查网络后重试。");
  }
  if ([403, 412, 429].includes(response.status)) {
    throw new RequestRestricted(`B 站暂时限制了请求（HTTP ${response.status}）。请稍后重试。`);
  }
  if (!response.ok) throw new Error(`B 站请求失败（HTTP ${response.status}）。`);
  try {
    return await response.json();
  } catch {
    throw new Error("B 站返回了无法读取的播放数据。");
  }
}

function readData(payload) {
  if (payload?.data?.v_voucher || [-352, -412, -509].includes(payload?.code)) {
    throw new RequestRestricted("B 站暂时限制了请求。请刷新视频页，如有验证请先完成，再稍后重试。");
  }
  if (payload?.code === 0 && payload.data) return payload.data;
  if ([-101, -400, -403, -404, 62002, 62004, 62012].includes(payload?.code)) {
    throw new Error("当前账号无法获取此视频的播放数据。请确认网页中可以正常播放。");
  }
  throw new Error(`B 站未返回播放数据（${payload?.code ?? "未知错误"}）。`);
}

export async function getVideo(videoId) {
  const query = /^av/i.test(videoId) ? { aid: videoId.slice(2) } : { bvid: videoId };
  const data = readData(await apiPayload("/x/web-interface/view", query));
  if (!/^BV[0-9A-Za-z]{10}$/i.test(data.bvid)) throw new Error("无法读取视频编号。");
  const pages = (Array.isArray(data.pages) && data.pages.length ? data.pages : [data])
    .flatMap((part, index) => {
      const cid = Number(part?.cid);
      if (!Number.isSafeInteger(cid) || cid < 1) return [];
      const page = Number(part.page);
      return [{
        cid,
        page: Number.isSafeInteger(page) && page > 0 ? page : index + 1,
        title: String(part.part || "").slice(0, 160),
        duration: Math.max(0, Number(part.duration) || 0)
      }];
    });
  if (!pages.length) throw new Error("B 站没有返回可下载的分 P。");
  return { bvid: data.bvid, title: String(data.title || data.bvid).slice(0, 200), pages };
}

async function getWbiKey() {
  if (Date.now() < wbiExpires) return wbiKey;
  if (!pendingKey) {
    pendingKey = (async () => {
      const payload = await apiPayload("/x/web-interface/nav");
      const images = payload?.data?.wbi_img;
      const pool = [images?.img_url, images?.sub_url]
        .map(url => /\/([a-f\d]{32})\.[^/?]+(?:\?.*)?$/i.exec(url ?? "")?.[1] ?? "").join("");
      if (pool.length !== 64) throw new Error("B 站未返回播放签名所需的数据。");
      wbiKey = WBI_ORDER.map(index => pool[index]).join("");
      wbiExpires = Date.now() + 30 * 60 * 1000;
      return wbiKey;
    })().finally(() => { pendingKey = null; });
  }
  return pendingKey;
}

async function playInfo(bvid, cid, quality) {
  const options = { bvid, cid, qn: quality, fnval: 16, fnver: 0, fourk: 0 };
  try {
    const params = new URLSearchParams({ ...options, wts: Math.floor(Date.now() / 1000) });
    params.sort();
    params.set("w_rid", md5(params.toString() + await getWbiKey()));
    return readData(await apiPayload("/x/player/wbi/playurl", params));
  } catch (signedError) {
    if (signedError instanceof RequestRestricted) throw signedError;
    try {
      return readData(await apiPayload("/x/player/playurl", options));
    } catch (legacyError) {
      if (!legacyError.message.includes("未知错误")) throw legacyError;
      throw signedError;
    }
  }
}

function urlsFor(stream) {
  const backups = stream?.backupUrl ?? stream?.backup_url;
  return [...new Set([
    stream?.baseUrl, stream?.base_url, stream?.url,
    ...(Array.isArray(backups) ? backups : [])
  ].map(mediaUrl).filter(Boolean))];
}

function playableTracks(streams) {
  return (Array.isArray(streams) ? streams : []).flatMap(stream => {
    const urls = urlsFor(stream);
    return urls.length ? [{ ...stream, urls }] : [];
  });
}

function audioTracks(data) {
  return playableTracks(data.dash?.audio)
    .sort((a, b) => Number(b.bandwidth || 0) - Number(a.bandwidth || 0));
}

function alternateUrls(tracks) {
  return [...new Set(tracks.flatMap(track => track.urls))];
}

function combinedStreams(data) {
  if (!Array.isArray(data.durl) || !data.durl.length) return [];
  const urls = data.durl.map(urlsFor);
  return urls.every(list => list.length) ? urls : [];
}

export async function probeFormats(bvid, cid) {
  const data = await playInfo(bvid, cid, 80);
  const video = playableTracks(data.dash?.video);
  const combined = combinedStreams(data);
  const available = {};
  for (const [format, quality] of Object.entries(FORMATS)) {
    if (format === "mp3") {
      if (audioTracks(data).length || combined.length) available[format] = true;
    } else if (video.some(track => Number(track.id) === quality) ||
      (combined.length && Number(data.quality) === quality)) {
      available[format] = true;
    } else if (video.length) {
      available[format] = false;
    }
  }
  return available;
}

export async function getStreams(bvid, cid, format) {
  const quality = FORMATS[format];
  const data = await playInfo(bvid, cid, quality);
  if (!data.dash && !data.durl?.length) {
    throw new Error("B 站未返回音视频地址。请刷新视频页后重试。");
  }
  const audio = alternateUrls(audioTracks(data));
  const combined = combinedStreams(data);
  if (format === "mp3") {
    if (audio.length) return { tracks: [{ kind: "audio", urls: audio }] };
    if (combined.length) return { tracks: combined.map(urls => ({ kind: "combined", urls })) };
    throw new Error("B 站没有提供可下载的音轨。");
  }
  const videoTracks = playableTracks(data.dash?.video)
    .filter(track => Number(track.id) === quality)
    .sort((a, b) => {
      const codec = track => Number(/^avc/i.test(track.codecs ?? "") || track.codecid === 7);
      return codec(b) - codec(a) || Number(b.bandwidth || 0) - Number(a.bandwidth || 0);
    });
  if (videoTracks.length) {
    return {
      tracks: [{ kind: "video", urls: alternateUrls(videoTracks) }, ...(audio.length ? [{ kind: "audio", urls: audio }] : [])]
    };
  }
  if (combined.length && Number(data.quality) === quality) {
    return { tracks: combined.map(urls => ({ kind: "combined", urls })) };
  }
  throw new Error(`此分 P 没有可用的 ${format}。请查看网页播放器可用的画质。`);
}
