# Testing

## 命令

```bash
npm run typecheck   # TypeScript
npm test            # 构建 + Vitest（13 个文件、53 个测试）
npm run build       # esbuild 服务端/worker/前端
```

`npm test` 会先运行 `scripts/build.mjs`，因此也验证了服务端、图片 worker 和浏览器端能够打包。CI 使用 `npm ci --ignore-scripts`，依赖包内的预编译原生模块；不需要在 CI 中重新编译 `better-sqlite3` 或下载 Electron 二进制。

## 覆盖范围

- `tests/raw.test.ts`：真实 RAW 解码、导入、缩略图、评分、裁切、导出与原图哈希不变。
- `tests/cameraLook.test.ts`：1.0 机内 JPEG + 中性 RAW LUT、LUT 应用、命名基础风格。
- `tests/localScore.test.ts`：清晰/模糊、严重过曝、阈值失效与旧缓存。
- `tests/workflow.test.ts`：导入、评分、标签、相册、设置、状态与重启持久化。
- `tests/renderExport.test.ts`：调色/裁切/组合导出、失败隔离、风格方案。
- `tests/jobs.test.ts`：批量任务、取消、逐张错误与本地评分零 AI 调用。
- `tests/provider.test.ts`、`tests/doubaoDesktop.test.ts`：OpenCode HTTP 契约、豆包 CDP 流程（Mock）。
- `tests/nodeSqlite.test.ts`：Electron `node:sqlite` 迁移与事务兼容。
- `tests/systemDialog.test.ts`：Windows PowerShell GBK/UTF-8 路径编码。

## 测试素材

`tests/fixtures/raw/Canon-EOS-D60.CRW`：

- CC0 1.0 公共领域样本；
- 来源：RevelRaw CC0 sample set / raw.pixls.us；
- SHA-256：`2b98659ecff170af1dfe44f89b493139e75e995b2979686f6ff0847cfb56b97f`；
- 仅用于测试，不随应用分发。

## 手工冒烟清单

1. 导入包含 JPEG 与 RAW 的目录，确认原图时间戳/哈希不变。
2. 生成缩略图、查看大图、切换基础外观/调色后/裁切。
3. 本地评分；检查分值与扣分原因。
4. 生成 AI 评分、标签、调色方案、裁切建议（可用 Mock Provider）。
5. 应用调色/裁切，导出 JPEG/PNG/WebP；确认重名不覆盖。
6. 生成 XMP 并写入授权预设目录；回读校验。
7. 重启应用，确认评分、标签、相册和已应用方案仍在。

## CI

`.github/workflows/ci.yml` 在 `windows-latest`、Node.js 22 上执行：

```text
npm ci --ignore-scripts → npm run typecheck → npm test → npm run build
```
