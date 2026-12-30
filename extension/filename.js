const encoder = new TextEncoder();
const size = value => encoder.encode(value).length;

function clean(value) {
  return String(value || "").normalize("NFC")
    .replace(/[<>:"/\\|?*\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "_")
    .replace(/^[. ]+|[. ]+$/g, "");
}

function fit(value, budget) {
  let result = "";
  for (const char of value) {
    budget -= size(char);
    if (budget < 0) break;
    result += char;
  }
  return result.trimEnd().replace(/[. ]+$/, "");
}

export function filename(video, item, format) {
  const title = clean(video.title) || video.bvid;
  const multi = video.pages.length > 1;
  const part = multi ? clean(item.title) : "";
  const number = multi ? " - P" + String(item.page).padStart(2, "0") : "";
  // Reserve space for browser conflict suffixes and the extension.
  const budget = 220 - size(number) - (part ? 1 : 0);
  const label = fit(part, Math.max(Math.floor(budget / 2), budget - size(title)));
  let stem = fit(title, budget - size(label)) + number + (label ? " " + label : "");
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(?:\.|$)/i.test(stem)) stem = "_" + stem;
  return "Bilibili/" + stem + (format === "mp3" ? ".mp3" : ".mp4");
}
