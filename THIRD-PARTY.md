# 第三方组件

构建时通过 npm 安装固定版本的 FFmpeg WebAssembly 组件，并复制浏览器所需文件到 `dist`。

| 组件 | 版本 | 许可证 |
| --- | --- | --- |
| `@ffmpeg/ffmpeg` | 0.12.15 | [MIT](extension/vendor/licenses/ffmpeg-wasm-MIT.txt) |
| `@ffmpeg/core` | 0.12.10，单线程 | [GPL-2.0-or-later](extension/vendor/licenses/GPL-2.0.txt) |
| `@ffmpeg/types`（间接依赖） | 0.12.4 | [MIT](extension/vendor/licenses/ffmpeg-wasm-MIT.txt) |

对应的源代码、构建脚本和 FFmpeg 及所链接库的版本信息见 [ffmpeg.wasm v12.15 发布](https://github.com/ffmpegwasm/ffmpeg.wasm/releases/tag/v12.15)、[构建配方](https://github.com/ffmpegwasm/ffmpeg.wasm/blob/v12.15/Dockerfile) 和 [FFmpeg n5.1.4 源码](https://github.com/FFmpeg/FFmpeg/tree/n5.1.4)。各链接库遵循各自的许可证。

Git 仓库发布项目源码及依赖锁文件。构建产物中的 FFmpeg WebAssembly 由 npm 提供，随构建产物一起再分发时应按上游许可证提供相应材料。

[v1.0.4 发布页](https://github.com/Rensei101/bilibili-downloader/releases/tag/v1.0.4) 的 `FFmpeg-Sources-1.0.4.zip` 包含 ffmpeg.wasm v12.15 的构建脚本及其 Dockerfile 所列的上游库源码。构建扩展时使用 npm 锁文件指定的预编译核心。
