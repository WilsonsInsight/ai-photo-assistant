# AI Photo Assistant 1.0

[![CI](https://github.com/WilsonsInsight/ai-photo-assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/WilsonsInsight/ai-photo-assistant/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](package.json)

本地优先的 AI 摄影后期辅助桌面应用：照片库、技术评分、AI 评分、标签、调色与裁切方案、Lightroom 预设、批量导出。原图只读，所有派生数据保存在本地。

> **版本说明**：本仓库是 **1.0.0** 的源码快照。后续 2.0 / 3.0 使用独立的源码与安装包，不在本仓库内。1.0 的相机外观是基于机内 JPEG 的经验 LUT，不是 Lightroom DCP 相机匹配。

A local-first desktop photo assistant for technical/AI scoring, tagging, grading, cropping, Lightroom XMP presets and batch export. The original files are never modified.

## 下载

Windows 10/11 x64 便携版见 [GitHub Releases](https://github.com/WilsonsInsight/ai-photo-assistant/releases)：

- `AI-Photo-Assistant-1.0.0-portable.exe`
- 单文件，无需安装；首次运行会在 `%APPDATA%\AI Photo Assistant\data\` 创建数据目录
- 未做代码签名，Windows SmartScreen 可能提示未知发布者
- SHA-256：`35cb148800ac29fcd250a22291190b7bf9fe6de0c72966227ad502609d02cea2`

## 功能

- **照片库**：导入 JPEG / PNG / WebP / TIFF 与约 40 种 RAW（DNG、CR2、CR3、NEF、ARW、RAF、RW2、ORF 等），网格浏览、搜索、按标签/评分/相册筛选。
- **真实 RAW 解码**：使用 [FlashRaw](https://github.com/ybouane/flashraw) 的 Rust/WASM 解码器；嵌入 JPEG 只用于列表缩略图和 1.0 的相机外观校准，不冒充 RAW 输出。
- **相机外观（1.0）**：读取机内 JPEG 预览与中性传感器解码，按 RGB 通道做分位数匹配，生成 3×256 LUT；按照片内容哈希缓存。可切换中性或内置标准/风景/人像/鲜艳/黑白基础风格。
- **本地技术评分**：完全离线分析对焦、模糊、曝光、高光/暗部裁切、对比度、色偏和信息量，输出 1～10 分与扣分原因。
- **AI 评分 / 标签 / 文案 / 调色 / 裁切**：支持豆包桌面版（本机 CDP，无需 API Key）与 OpenCode Go（HTTP API）；AI 输出经 Zod 严格校验，失败不会写入默认值。
- **调色与裁切**：14 个可执行参数；AI 方案、摄影师风格推荐或手动滑块先预览，再应用。裁切使用方向校正后的归一化坐标。
- **相册**：只做分组，不移动、重命名或删除原图，也不删除评分、标签和编辑。
- **Lightroom**：生成 Camera Raw XMP 预设并写入用户授权目录，回读校验；不声称 Lightroom 会自动加载。
- **批量导出**：JPEG / PNG / WebP；临时文件 + fsync + 原子 rename，重名自动追加序号。
- **桌面版**：Electron 单文件便携 exe；本地服务只绑定 `127.0.0.1`。

## 技术栈

- Node.js 22+ / TypeScript
- Electron 45
- Express 5
- better-sqlite3（开发/服务端）与 Electron 内置 `node:sqlite`（桌面版）
- sharp
- FlashRaw（Rust/WASM RAW 解码）
- esbuild + Vitest
- 原生 HTML/CSS/TypeScript 前端，无前端框架

## 快速开始

环境：Windows 10/11，Node.js 22+，npm 10+（验证环境为 npm 11）。项目在 Windows 10.0.22621、Node.js 26.13.1、Electron 45.4.1 上验证。

```bash
git clone https://github.com/WilsonsInsight/ai-photo-assistant.git
cd ai-photo-assistant
npm install
npm run build
npm start
```

浏览器打开 <http://127.0.0.1:4173>。

桌面窗口：

```bash
npm run desktop   # 构建 + 生成图标 + Electron
```

生成便携 exe：

```bash
npm run dist      # release/AI-Photo-Assistant-1.0.0-portable.exe
```

首次打包可能需要下载 Electron / NSIS 工具链；如需完全离线构建，可把 NSIS 放到 `tools/nsis`（该目录不随仓库分发）。`build/icon.png`、`build/icon.ico` 由 `scripts/make-icon.mjs` 生成。

### 原生依赖排查

如果 npm 提示 `better-sqlite3` / `esbuild` 的 install scripts 未批准，且启动时报原生模块加载失败：

```bash
npm install-scripts approve better-sqlite3 esbuild
npm rebuild better-sqlite3
```

便携 exe 使用 Electron 内置的 `node:sqlite`，不依赖 `better-sqlite3` 的 ABI；`sharp` 使用 N-API 预编译二进制，无需本机 C++ 编译器。

如果 Electron 二进制缺失：

```bash
npm install-scripts approve electron
node node_modules/electron/install.js
```

## 配置

- `.env.example`：数据目录、监听地址、端口、worker 数等环境变量样例。
- `config/settings.example.json`：评分阈值、AI Provider、导出默认值样例。
- `config/providers.example.json`：Provider 配置样例。
- 实际设置保存在数据目录的 SQLite `settings` 表；OpenCode API Key 使用 Windows DPAPI（当前用户）或本地 AES-256-GCM 密钥文件加密，不回显、不写日志。
- 默认数据目录：源码运行 `./data`；桌面版 `%APPDATA%\AI Photo Assistant\data`。数据库、缩略图、预览缓存和密钥文件都在此目录。

### AI Provider

- **豆包桌面版**：通过 CDP 驱动本机豆包桌面版，不需要 API Key；会上传小尺寸分析图并使用当前登录账号。支持自动检测/启动。
- **OpenCode Go**：OpenAI 兼容 HTTP API，需要 API Key；设置页可刷新模型列表。

详见 [docs/AI_PROVIDERS.md](docs/AI_PROVIDERS.md)。

## 相机外观（1.0 边界）

1.0 的“相机匹配”是**经验校准**：

- 读取机内 JPEG 预览与 FlashRaw 中性 RAW 解码；
- 两者缩放到 512×512，按 R/G/B 分位数生成 3×256 LUT；
- 渲染时把 LUT 应用到真实传感器像素，再叠加调色参数；
- 不是 Adobe Camera Matching DCP，也不承诺与 Lightroom 像素一致。

2.0 起改为直接读取 Lightroom Classic 的 DCP；本仓库不包含该实现。

## 数据与隐私

- 原图只读：应用不会移动、重命名或覆盖原始照片。
- 本地评分完全离线，不调用任何 AI Provider。
- AI 功能会把临时的小尺寸 JPEG 发送给所选 Provider；临时文件在调用结束后删除，GPS/EXIF 不转发。
- 没有遥测、账号系统或云端同步。
- API Key 加密保存在本地；不会写入日志或示例配置。

详见 [PRIVACY.md](PRIVACY.md) 与 [docs/LICENSES.md](docs/LICENSES.md)。

## 测试

```bash
npm run typecheck
npm test
```

`npm test` 会先构建，再运行 13 个测试文件、53 个测试，覆盖 RAW 解码、相机 LUT、相册、评分、任务、Provider、XMP、Electron `node:sqlite` 适配器等。测试使用 CC0 的 Canon EOS D60 CRW 样本，来源与哈希见 [tests/fixtures/raw/README.md](tests/fixtures/raw/README.md)。详细清单见 [docs/TESTING.md](docs/TESTING.md)。

## 目录结构

```text
electron/       Electron 主进程
src/            服务端、图像管线、AI、数据库、前端
public/         HTML/CSS 源文件（app.js 由构建生成）
scripts/        esbuild、Electron、图标脚本
config/         配置样例
docs/           功能、Provider、RAW、许可证与测试文档
tests/          Vitest 测试与 CC0 RAW 样本
```

## 已知限制

- Windows 优先；文件夹选择器使用 PowerShell，其他平台需手动输入绝对路径。
- 1.0 的相机外观是经验 LUT，不是 DCP 相机匹配。
- 软件内渲染与 Lightroom 不承诺像素一致。
- AI 能力依赖外部 Provider，输出会做结构校验但不保证审美正确。
- 不包含云同步、移动端或多人协作。

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。请勿提交 API Key、个人照片、Adobe DCP 资产或 `data/` 目录。

## 安全

见 [SECURITY.md](SECURITY.md)。安全问题请通过 GitHub Security Advisories 私下报告。

## 许可证

[MIT](LICENSE)。第三方依赖与参考项目说明见 [docs/LICENSES.md](docs/LICENSES.md)。
