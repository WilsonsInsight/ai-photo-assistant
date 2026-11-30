# 本地评分：阈值、算法与缓存

本地评分是**技术质检**，完全离线，不调用 AI、不消耗 Token，也不等同于 AI 美学评分。总分为 1～10 的整数，并输出每个子项的指标、阈值、是否通过、扣分和中文原因。

## 分析流程

1. 普通图片使用 libvips/sharp 解码，按 EXIF Orientation 自动旋转，去除透明通道（白底合成）；RAW 使用 FlashRaw 真实传感器解码（半尺寸），方向已应用。评分从不使用相机嵌入 JPEG 预览。
2. 将画面缩放到最长边 `analysisMaxEdge`（默认 1024px，不放大）。所有图片在同一像素密度下比较，避免“原图越大 Laplacian 方差越高”的尺度偏差。
3. 计算亮度、RGB 均值、256 桶直方图。
4. 在归一化灰度图上计算 Laplacian 方差（对焦/模糊）和 Sobel 边缘密度。
5. 计算高光/暗部裁切比例、平均亮度、对比度（亮度标准差）、色偏、64 桶亮度熵。
6. 按阈值扣分，`score = clamp(round(10 - 总扣分), 1, 10)`。

指标与阈值定义在 `src/domain/types.ts`（`LocalScoreThresholds` / `DEFAULT_LOCAL_THRESHOLDS`），可在 UI 设置中修改并持久化。

## 默认阈值

| 字段 | 默认值 | 含义 |
| --- | ---: | --- |
| `blurVarianceMin` | 95 | 归一化灰度图 Laplacian 方差下限；低于此值提示模糊/失焦 |
| `edgeDensityMin` | 0.012 | Sobel 幅值 > 36 的像素占比下限 |
| `highlightClipMax` | 0.03 | 亮度 ≥ 249 的像素比例上限 |
| `shadowClipMax` | 0.03 | 亮度 ≤ 5 的像素比例上限 |
| `severeHighlightClipMax` | 0.10 | 亮度 ≥ 253 的像素比例上限（严重过曝） |
| `severeShadowClipMax` | 0.10 | 亮度 ≤ 1 的像素比例上限（严重死黑） |
| `meanLumaMin` / `meanLumaMax` | 0.18 / 0.82 | 平均亮度合理区间 |
| `contrastMin` | 0.10 | 亮度标准差（归一化）下限 |
| `colorCastMax` | 0.12 | RGB 通道均值的最大差 |
| `entropyMin` | 3.0 | 64 桶亮度熵下限 |
| `analysisMaxEdge` | 1024 | 分析图最长边 |

## 扣分规则

| 检查 | 触发条件 | 扣分 |
| --- | --- | ---: |
| 对焦/模糊 | Laplacian 方差 < 阈值 | 1～4，越模糊扣得越多 |
| 有效边缘/细节 | 边缘密度 < 阈值 | 1～2 |
| 高光裁切 | 严重高光比例 > 阈值 | 3 |
| 高光裁切 | 普通高光比例 > 阈值 | 1.5 |
| 暗部裁切 | 严重暗部比例 > 阈值 | 2.5 |
| 暗部裁切 | 普通暗部比例 > 阈值 | 1.5 |
| 曝光 | 平均亮度越界 | 1.5 |
| 对比度 | 对比度 < 阈值 | 1 |
| 色偏 | 通道均值差 > 阈值 | 1～2 |
| 信息量 | 熵 < 阈值 | 1.5 |

多个检查可以同时扣分，最终限制在 1～10。每个检查都带 `passed`、`deduction` 和可读的 `message`，界面在“本地检测明细”中展示。

## 缓存与失效

`local_scores` 每张照片一行，保存：

- `content_hash`：文件内容 SHA-256
- `algorithm_version`：当前为 `local-score-v1`
- `threshold_hash`：当前全部阈值的规范化 JSON 哈希
- `details_json`：完整指标和检查明细

重新评分时，只有内容哈希、算法版本、阈值哈希三者都匹配才复用缓存。任一变化都会重新计算；列表中旧结果会显示“过期”标记。文件内容变化时，AI 缓存也会被删除。

## 离线保证

本地评分服务只依赖 `SettingsStore`、`PhotoRepository`、`ScoreRepository` 和工作线程池，没有任何 Provider 依赖。自动化测试 `tests/localScore.test.ts` 与 `tests/jobs.test.ts` 断言本地评分过程中 AI 调用次数为 0。

## 分辨率注意事项

模糊检测在统一的长边 1024px 上执行，而不是在原始分辨率上执行。过小的图片不会被放大，因此其 Laplacian 方差仍可能与高分辨率图不同；这是检测的已知边界。阈值可以在设置中按自己的相机/题材调整，调整后缓存会依据阈值哈希自动失效。
