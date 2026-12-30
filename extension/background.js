import { RequestRestricted, FORMATS, MEDIA_DOMAINS, SITE, getVideo, probeFormats, videoFromUrl } from "./bilibili.js";

const OFFSCREEN = "processor.html";
const offscreenUrl = chrome.runtime.getURL(OFFSCREEN);
const metadata = new Map();
const ruleId = 1;
let setupRules;
let creatingDocument;

function ensureRules() {
  if (!setupRules) {
    setupRules = chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
      addRules: [{
        id: ruleId,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [{ header: "Referer", operation: "set", value: SITE + "/" }]
        },
        condition: {
          initiatorDomains: [chrome.runtime.id],
          tabIds: [chrome.tabs.TAB_ID_NONE],
          requestDomains: ["api.bilibili.com", ...MEDIA_DOMAINS],
          resourceTypes: ["xmlhttprequest"]
        }
      }]
    }).catch(error => {
      setupRules = null;
      throw error;
    });
  }
  return setupRules;
}

function getOffscreen() {
  return chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl]
  });
}

async function ensureOffscreen() {
  if ((await getOffscreen()).length) return;
  if (!creatingDocument) {
    creatingDocument = chrome.offscreen.createDocument({
      url: OFFSCREEN,
      reasons: ["BLOBS", "WORKERS"],
      justification: "Convert each selected video locally and retain its Blob until the browser saves it."
    }).finally(() => { creatingDocument = null; });
  }
  await creatingDocument;
}

function cachedVideo(id) {
  const entry = metadata.get(id);
  if (entry && Date.now() < entry.expires) return entry.promise;
  const promise = getVideo(id).catch(error => {
    if (metadata.get(id)?.promise === promise) metadata.delete(id);
    throw error;
  });
  if (metadata.size >= 24) metadata.delete(metadata.keys().next().value);
  metadata.set(id, { promise, expires: Date.now() + 120000 });
  return promise;
}

async function tabRequest(message, sender, videoId) {
  const tabId = sender.tab.id;
  if (message.kind === "STATUS") {
    if (!(await getOffscreen()).length) return { state: null };
    return chrome.runtime.sendMessage({ target: "processor", kind: "STATUS", tabId, videoId });
  }
  await ensureRules();
  const video = await cachedVideo(videoId);
  if (message.kind === "METADATA") return { video };
  if (message.kind === "PROBE") {
    const part = video.pages.find(page => page.cid === message.cid);
    if (!part) throw new Error("找不到此分 P。");
    try {
      return { available: await probeFormats(video.bvid, part.cid) };
    } catch (error) {
      if (error instanceof RequestRestricted) return { available: { warning: error.message } };
      throw error;
    }
  }
  if (!Object.hasOwn(FORMATS, message.format) || !Array.isArray(message.cids)) {
    throw new Error("下载格式或分 P 无效。");
  }
  const selected = new Set(message.cids);
  const parts = video.pages.filter(page => selected.has(page.cid));
  if (!parts.length) throw new Error("请至少选择一个分 P。");
  await ensureOffscreen();
  return chrome.runtime.sendMessage({
    target: "processor", kind: "START", tabId, videoId, video, parts, format: message.format
  });
}

// Some download managers trigger a second filename decision for blob URLs.
const pendingNames = new Map();
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const filename = pendingNames.get(item.url);
  if (filename) {
    pendingNames.delete(item.url);
    suggest({ filename, conflictAction: "uniquify" });
  } else {
    suggest();
  }
});

async function processorRequest(message) {
  if (message.kind === "UPDATE") {
    await chrome.tabs.sendMessage(message.tabId, {
      target: "panel", kind: "UPDATE", videoId: message.videoId, state: message.state
    }).catch(() => {});
    return {};
  }
  if (message.kind === "SAVE") {
    if (typeof message.url !== "string" || !message.url.startsWith(`blob:${chrome.runtime.getURL("")}`)) {
      throw new Error("本地文件地址无效。");
    }
    const { url, filename } = message;
    pendingNames.set(url, filename);
    const expiry = setTimeout(() => pendingNames.delete(url), 60000);
    try {
      const id = await chrome.downloads.download({
        url, filename, conflictAction: "uniquify", saveAs: false
      });
      return { id };
    } catch (error) {
      clearTimeout(expiry);
      pendingNames.delete(url);
      throw error;
    }
  }
  const [download] = await chrome.downloads.search({ id: message.id });
  return { download: download ? { state: download.state, error: download.error,
    name: download.filename?.split(/[\\/]/).pop() } : null };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== "background" || sender.id !== chrome.runtime.id) return;
  let pending;
  if (sender.url === offscreenUrl && ["UPDATE", "SAVE", "DOWNLOAD_STATE"].includes(message.kind)) {
    pending = processorRequest(message);
  } else if (sender.tab && sender.frameId === 0 &&
      ["METADATA", "PROBE", "START", "STATUS"].includes(message.kind)) {
    // The original injection URL can be stale after Bilibili's in-page navigation.
    const videoId = videoFromUrl(sender.tab.url ?? sender.url);
    if (!videoId || videoId !== message.videoId) {
      sendResponse({ error: "视频页面已切换，请重新打开下载面板。" });
      return;
    }
    pending = tabRequest(message, sender, videoId);
  } else {
    return;
  }
  pending.then(sendResponse, error => sendResponse({ error: error.message || "扩展内部错误。" }));
  return true;
});
