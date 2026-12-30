import { cp, mkdir, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "extension");
const output = join(root, "dist", "Bilibili-Downloader");
const core = join(root, "node_modules", "@ffmpeg", "core", "dist", "esm");
const ffmpeg = join(root, "node_modules", "@ffmpeg", "ffmpeg", "dist", "esm");
const coreFiles = ["ffmpeg-core.js", "ffmpeg-core.wasm"];
const wrapperFiles = (await readdir(ffmpeg)).filter(file => file.endsWith(".js"));

const manifest = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
const packageInfo = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
if (manifest.version !== packageInfo.version) {
  throw new Error("manifest.json 和 package.json 的版本必须一致。");
}

await mkdir(output, { recursive: true });
await cp(source, output, { recursive: true });
await cp(join(root, "LICENSE"), join(output, "LICENSE"));
for (const [directory, name, files] of [
  [core, "core", coreFiles],
  [ffmpeg, "ffmpeg", wrapperFiles]
]) {
  const target = join(output, "vendor", name);
  await mkdir(target, { recursive: true });
  await Promise.all(files.map(file => cp(join(directory, file), join(target, file))));
}

console.log(`B 站下载 ${manifest.version} 已构建。加载目录 dist/Bilibili-Downloader`);
