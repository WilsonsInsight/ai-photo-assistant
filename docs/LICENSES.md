# 许可证与参考来源

## 本项目

本项目代码以 MIT License 发布，见仓库根目录 `LICENSE`。

## 依赖

| 依赖 | 版本 | 许可证 | 用途 |
| --- | --- | --- | --- |
| sharp | 0.35.5 | Apache-2.0 | 图片解码/编码、EXIF 方向、缩略图、拼图 |
| flashraw | 0.4.0 | MIT OR Apache-2.0 | Rust/WASM 真实 RAW 传感器解码 |
| better-sqlite3 | 13.2.0 | MIT | 源码服务本地 SQLite 持久化 |
| node:sqlite | Electron 45 / Node 24 内置 | MIT | 桌面 exe 的 SQLite 持久化（无需原生 ABI 重编译） |
| express | 5.3.0 | MIT | 本地 HTTP 服务 |
| zod | 4.6.7 | MIT | AI 输出与设置参数校验 |
| electron | 45.4.1 | MIT | Windows 桌面窗口与打包 |
| electron-builder | 26.18.0 | MIT | 便携 exe 打包 |
| ws | 8.23.0（dev） | MIT | Mock CDP 自动化测试 |
| png-to-ico | 3.0.2（dev） | MIT | 生成 Windows 图标 |
| esbuild | 0.28.2 | MIT | 构建 |
| vitest | 5.1.1 | MIT | 自动化测试 |
| TypeScript | 7.0.2 | Apache-2.0 | 类型检查 |

完整依赖树及许可证可通过 `npm ls` 和 `node_modules/<pkg>/package.json` 核对。发布二进制时请保留相应依赖的许可证声明。FlashRaw 的完整 MIT/Apache-2.0 文本随 npm 包分发（`node_modules/flashraw`）。

## FlashRaw（RAW 解码）

- 版本：`flashraw@0.4.0`
- 源码：<https://github.com/ybouane/flashraw>，审查提交 `bee2ca1a2a9f4e044fddd37616a244bb1f370789`
- 许可证：MIT OR Apache-2.0
- 使用方式：从 npm 引入 WASM 解码器；未修改其源码。用于 DNG/CR2/CR3/NEF/ARW/RAF/RW2/ORF 等约 40 种 RAW 的真实传感器解码。

## Lightcraft

核对了 [storytold/lightcraft](https://github.com/storytold/lightcraft) 的实际仓库、许可证和参考版本（提交 `25252399dbe948c3a1d876aca7dbe63d86a1be20`，Apache-2.0/MIT，纯 Rust 自有 RAW 解码器架构）。

**本项目未复制或移植 Lightcraft 代码，也未引入其完整应用架构、状态管理或 UI 框架。** RAW 支持选择 FlashRaw WASM 作为最小可打包解码组件；渲染管线（`src/image/renderCore.ts`）是本项目独立实现的 8-bit RGB 像素处理 + sharp 编解码。相机外观匹配参考了 Lightcraft 的“机内 JPEG 与 RAW 配对统计/相机 profile”思路，但实现为独立的逐张 3×256 分位数 LUT（`src/image/cameraLook.ts`），未使用 Lightcraft 的相机 profile JSON、代码或图像资产。若后续移植任何 Lightcraft 代码，必须先保留版权与许可证声明，并只移植当前所需的最小图像处理能力。

## 豆包桌面版参考插件

参考了一个未随仓库分发的私有 Doubao / Lightroom 桥接插件（v1.1.0，未发现 LICENSE 文件，按私有插件处理）。仅参考其豆包桌面版 CDP 交互流程、端口/启动方式与页面选择器思路；本项目独立实现最小 CDP 客户端，未复制其完整插件、UI 或 Lightroom 桥接架构。豆包桌面版客户端本身的使用受字节跳动/豆包服务条款约束。

## 摄影师、外部图片与测试素材

- 摄影师/风格推荐由 AI 生成文本建议，**不打包、不抓取、不展示任何外部摄影师作品**。
- AI 可能生成与真实摄影师/风格相似或虚构的名称；界面将其作为风格建议，不声称合作、授权或本人调色。
- 除 `tests/fixtures/raw/Canon-EOS-D60.CRW` 外，测试图片由 `tests/helpers/fixtures.ts` 程序生成。该 CRW 是 raw.pixls.us / RevelRaw 发布的 **CC0 1.0** 公版样本（详见 `tests/fixtures/raw/README.md`）。
- 用户导入的照片仅保存在本机，除非用户主动执行 AI 功能，否则不会上传；上传的是剥离元数据的小尺寸分析图。

## 第三方服务条款

使用 OpenCode Go API 或豆包桌面版时，需遵守对应服务商的使用条款、隐私政策和数据保留政策。请自行确认模型是否支持图片输入、数据是否用于训练，以及所在地区的可用性。豆包桌面版会上传小尺寸分析图到当前登录账号的对话。
