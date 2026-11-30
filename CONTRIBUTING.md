# Contributing

感谢参与 AI Photo Assistant 1.0。提交前请先搜索现有 Issue，较大的功能或行为变更建议先开 Issue 讨论。

## 开发环境

- Windows 10/11
- Node.js 22+
- npm 10+（验证环境为 npm 11）

```bash
npm install
npm run build
npm start        # http://127.0.0.1:4173
npm run desktop  # Electron 窗口
```

## 提交前检查

```bash
npm run typecheck
npm test
npm run build
```

`npm test` 会先构建再运行 Vitest。涉及图像管线、数据库迁移、XMP 或 AI Provider 的改动，请补充或更新对应测试。

## 代码约定

- TypeScript，严格类型；不要用 `any` 绕过契约。
- 服务端与前端共享 `src/domain/types.ts` 的领域类型。
- 图像处理只在 `src/image/renderCore.ts` 的统一管线中实现；预览与导出必须走同一路径。
- 数据库迁移只追加，不修改已发布迁移。
- 保持本地优先：不引入遥测、云同步或强制账号。
- 不提交构建产物：`dist/`、`public/app.js`、`build/icon.*`、`release/`。
- 不提交个人数据：`data/`、照片、数据库、日志、API Key。
- 不提交 Adobe DCP 或其他无再分发许可的相机资产。

## Pull Request

- 一个 PR 聚焦一个主题，说明动机、行为变化、测试方式和风险。
- 用户可见变化请更新 README 或 `docs/`。
- 不要 force-push 已审查的分支；不要修改无关文件。
- 提交信息建议使用 `type: summary`，例如 `fix: preserve orientation on export`。

## 测试素材

`tests/fixtures/raw/Canon-EOS-D60.CRW` 是 CC0 1.0 样本，来源与 SHA-256 见 `tests/fixtures/raw/README.md`。新增测试素材必须明确许可证并保持文件哈希稳定。

## 安全问题

不要用公开 Issue 报告漏洞，请按 [SECURITY.md](SECURITY.md) 私下报告。
