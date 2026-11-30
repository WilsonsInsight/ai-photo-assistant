# AI Provider：OpenCode Go 与豆包桌面版

任务层（`src/services/aiService.ts`）只接收通过 Schema 校验的结构化 JSON，不依赖厂商原始响应结构。两个 Provider：

| Provider | 接入方式 | Token 用量 |
| --- | --- | --- |
| OpenCode Go | HTTP OpenAI Chat Completions 兼容 API | 读取响应 `usage`；缺失显示未知 |
| 豆包桌面版 | 本机豆包客户端 CDP（Chrome DevTools Protocol） | 桌面版不返回，显示未知 |

## 任务

| 任务 | 方法 | 输入 | 输出 |
| --- | --- | --- | --- |
| `score` | `AiService.aiScore` | 分析图、尺寸、已有标签 | 1～10 总分、理由、四个维度 |
| `tags` | `AiService.aiTags` | 分析图 | 中文标签数组 |
| `caption` | `AiService.captionForExport` | 本组小尺寸拼图 + 标签/风格元数据 | 4～10 字左右的朋友圈文案 |
| `grading` | `AiService.aiGrading` | 分析图、标签 | 完整 14 参数方案 + 理由 |
| `crop` | `AiService.aiCrop` | 分析图 | 归一化裁切框 + 比例 + 理由 + 置信度 |
| `style_recommendation` | `AiService.aiStyle` | 分析图、标签 | 主题、确定性、1～3 个带完整参数的风格推荐 |

所有任务使用中文 Prompt、严格 JSON 结构提示、`parseAiJson` 提取 JSON、Zod 校验；未知字段与越界数值会被拒绝。

**风格推荐的兼容层**：真实豆包桌面版常把 `params` 写成中文键（曝光/对比度/高光/白色色阶/去朦胧…）或返回 `纹理`、`晕影`。风格任务会先把中文键映射为引擎英文字段，数值字符串会显式转换，越界值会被夹到合法范围并记录提示；`纹理`在未提供清晰度时按清晰度近似执行，`晕影`等当前引擎不支持的字段不应用，并在风格卡片显示“未应用”警告，不会静默忽略。若所有推荐参数都为 0 或仅含不支持字段，任务会明确失败，不生成空方案。

## OpenCode Go

- 官方文档：<https://opencode.ai/docs/console/go>、<https://opencode.ai/docs/console/api/inference>
- 默认 Base URL：`https://opencode.ai/inference/go`
- 对话：`POST {baseUrl}/openai/v1/chat/completions`
- 模型列表：`GET {baseUrl}/v1/models`（官方文档）
- 鉴权：`Authorization: Bearer <API Key>`
- 会话：`x-opencode-session: <稳定会话 ID>`
- User-Agent：`ai-photo-assistant/1.0`

**模型选择**：设置页的 OpenCode 卡片提供“刷新模型”，调用 `/v1/models` 拉取当前账号可用模型并填入可编辑选择列表；也可手动输入模型 ID。请选择支持图片输入的模型。

请求体为 OpenAI Chat Completions 多模态格式：

```json
{
  "model": "<vision-capable-model>",
  "messages": [
    { "role": "system", "content": "…" },
    {
      "role": "user",
      "content": [
        { "type": "text", "text": "…" },
        { "type": "image_url", "image_url": { "url": "data:image/jpeg;base64,…" } }
      ]
    }
  ],
  "temperature": 0.2,
  "max_tokens": 900,
  "stream": false
}
```

OpenCode Go 官方文档说明各 API 家族之间会做转换，但**图片输入能力取决于所选模型**。默认示例 `claude-haiku-5-5` 只是起点，用户必须自行确认模型支持图片输入。

## 豆包桌面版（CDP）

不再调用火山方舟 HTTP API，不保存豆包 API Key。直接驱动本机已登录的豆包桌面客户端：

1. 检查 `http://127.0.0.1:<cdpPort>/json/version`。
2. 未在调试端口运行时，按设置 `autoRestart` 决定是否关闭当前豆包并以 `--remote-debugging-port=<port>` 启动；默认端口 9333。
3. 连接 `chrome://doubao-chat/chat` 页面。
4. 开新对话 → 通过隐藏 file input 上传小尺寸分析图 → 用 paste 事件写入提示词 → Enter 发送。
5. 等待回复正文稳定且出现复制按钮，读取最后一条回复，提取 JSON 并用 Zod 校验。
6. 桌面版不提供 Token 用量，统一记录 `usage.source="unknown"`，界面显示“未知”，不伪造成估算值。

参考实现：一个未随仓库分发的私有 Doubao / Lightroom 桥接插件（未发现许可证文件）。本项目只参考其 CDP 交互流程和页面选择器，独立实现代码，未复制其完整插件架构或源码。CLI/桌面版仍是单通道；所有请求在进程内串行。

### 配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `exePath` | `D:\Doubao\app\Doubao.exe` | 豆包桌面版可执行文件；设置页可“检测”开始菜单/常见路径 |
| `cdpPort` | `9333` | 调试端口 |
| `timeoutMs` | `180000` | 回复等待超时 |
| `autoRestart` | `true` | 端口不在线时是否关闭当前豆包并重启；会丢失当前聊天窗口，界面已提示 |
| `concurrency` | `1` | 固定单通道 |

**失败行为**：找不到可执行文件、端口未启动、页面/选择器不匹配、上传失败、回复无 JSON、超时都会作为该张失败返回，不生成默认分或假结果。批量任务中其他照片继续。

## 配置与示例

UI 设置中可配置：

- 当前 Provider
- OpenCode Go：Base URL、模型（可刷新选择）、会话 ID、超时、并发
- 豆包桌面版：可执行文件、CDP 端口、回复超时、自动重启
- 最大重试次数（仅 OpenCode HTTP；桌面版不自动重试，避免重复对话）
- OpenCode API Key（写入后不回显）

示例文件：[`config/providers.example.json`](../config/providers.example.json)、[`config/settings.example.json`](../config/settings.example.json)。示例中**不包含任何真实密钥**。

## 安全与隐私

- 上传前用真实图像解码（普通图片由 sharp，RAW 由 FlashRaw）缩放到最长边 1560px、质量 82 的 JPEG；**EXIF/GPS 被剥离**。RAW 不会上传嵌入预览。
- 豆包桌面版会使用当前登录账号，图片/提示词会进入该账号的豆包对话；请自行确认隐私设置。
- 临时上传文件写入系统临时目录，调用结束（成功或失败）即删除。
- 不发送完整分辨率原图；文案任务使用最多 4 张 512px 拼图。
- OpenCode API Key：Windows 当前用户 DPAPI；不可用时退回 AES-256-GCM 本地密钥文件。错误响应体会把 Key 替换为 `[REDACTED]`。
- AI 输出只作为评分/标签/参数/文案输入，不能触发文件写入、命令执行或修改原图。
- 本地评分没有 Provider 依赖，测试断言过程中 AI 请求为 0。

## 缓存、超时、重试与取消

缓存键包含：任务类型、Provider、模型、Prompt 版本、照片内容哈希、参数哈希；OpenCode 还包含 Base URL，豆包包含 exe 路径与端口。失败不写缓存；文件内容变化会删除该照片的 AI 缓存。

- 超时：OpenCode 默认 90 秒；豆包默认 180 秒。
- 重试：OpenCode 仅对 429/5xx/网络错误做有限重试（最多 3 次），尊重 `Retry-After`；豆包桌面版不自动重试。
- 批任务取消：停止后续排队任务；豆包已发出的对话或 OpenCode 已发出的 HTTP 请求可能已被计入，界面明确提示不能承诺退回。

## 真实验证状态

- **豆包桌面版：已实测**。本机 Lightroom 测试之外的单独验证中，使用测试图调用 AI 评分，10.6 秒返回 `score=6`、四维度和中文理由；随后调用 AI 调色方案，12.0 秒返回完整 14 参数和中文理由；Token 用量显示未知。关闭豆包后再次调用，Provider 自动以调试端口启动，19.1 秒完成评分。`tests/doubaoDesktop.test.ts` 还使用本地 Mock CDP 服务验证了新对话、上传、粘贴、发送、读取 JSON 的完整命令序列。
- **OpenCode Go：未用真实 Key 验证**。`tests/provider.test.ts` 使用本地 HTTP Mock 验证对话请求、`/v1/models` 模型列表、会话头、Token 用量、非法 JSON 和有限重试。模型列表接口的真实账号结果需用户用自己的 Key 验证。
- 生产代码没有 Mock 回退。
