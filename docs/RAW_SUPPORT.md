# RAW 解码

## 实现

RAW 解码使用 **FlashRaw 0.4.0** 的 Rust/WASM 解码器（MIT OR Apache-2.0）：

- npm：`flashraw`
- 源码：<https://github.com/ybouane/flashraw>（审查提交 `bee2ca1a2a9f4e044fddd37616a244bb1f370789`）
- 支持约 40 种 RAW：DNG、CR2、CR3、CRW、NEF/NRW、ARW/SR2/SRF/ARQ、RAF、RW2/RWL、ORF/ORI、PEF、SRW、MRW、IIQ、MOS、3FR/FFF、KDC/DCR/DCS、ERF、MEF、X3F、ARI 等。
- 纯 WASM，不需要为 Electron 重新编译原生 RAW 库。

## 哪些环节使用真实 RAW 解码

| 环节 | 数据来源 |
| --- | --- |
| 导入元数据 | FlashRaw `readMetadata`：相机、尺寸、方向、默认裁剪 |
| 照片库缩略图 | 优先相机嵌入预览（仅 UI 小图）；无预览时用半尺寸真实 RAW 解码 |
| 本地评分 | 真实 RAW 半尺寸解码 → 按方向校正后的画面分析 |
| 软件内预览 | 真实 RAW 半尺寸解码 → 裁切 → 相机外观 LUT（由机内 JPEG 校准）→ 调色管线 |
| AI 分析图 | 真实 RAW 半尺寸解码 → 缩放到 1560px → 上传 |
| 最终导出 | 真实 RAW **全分辨率**解码 → 裁切 → 相机外观 LUT / 命名风格 → 调色 → 编码 |

**嵌入 JPEG 预览不用于评分、AI 分析或最终导出，也不作为预览/导出的图像源。** 它用于两处：列表缩略图，以及生成相机外观 LUT 时的参考统计。LUT 只改变真实传感器像素的色调/色彩映射；输出分辨率和细节仍来自 RAW 解码。如果 FlashRaw 无法读取某个 RAW，该文件在导入时进入 `failed` 列表并给出错误，不会伪造结果。

## 相机外观匹配

- 每张 RAW 首次预览/导出时，worker 读取机内中等尺寸 JPEG（约 1200～3000px，优先 1620px 预览）与 FlashRaw 半尺寸中性解码，两者按方向校正后缩放到 512×512。
- 对 R/G/B 三个通道做分位数匹配，得到每通道 256 项 LUT，并做单调化/平滑；LUT 缓存在 `camera_looks` 表，按照片内容哈希失效。
- 默认 `auto` 为相机匹配；用户可逐张切换 `neutral`（移除）或 `standard/landscape/portrait/vivid/monochrome`（命名基础风格）。
- 嵌入预览的方向使用 FlashRaw 的 preview descriptor orientation，不假定与 RAW 相同；缩略图同样按该方向旋转。
- **注意**：这是基于机内 JPEG 的经验校准，不是 Nikon/Adobe Camera Matching 配置文件的精确复刻，也不声称像素一致。

## 方向与色彩

- FlashRaw 的 `rgba8` 输出是“display-ready sRGB，已应用 EXIF 方向”。
- 导入时保存方向校正后的宽高（例如 8256×5504、方向 8 的 NEF 显示为 5504×8256）。
- 后续裁切坐标使用方向校正后的归一化坐标，与 JPEG 路径一致。
- 输出仍转换为 sRGB 并嵌入 sRGB ICC Profile。

## 性能

在本机实测一张 Nikon Z 7II 45MP NEF（8256×5504）：

| 操作 | 耗时 |
| --- | ---: |
| `readMetadata` | 约 143ms |
| 半尺寸 RGBA 解码（2752×4128，用于预览/评分/AI） | 约 650ms |
| 全尺寸 RGBA 解码（5504×8256，用于导出） | 约 2.4s |
| 全尺寸裁切+调色+JPEG 导出 | 约 3.2s 总计 |

实际耗时取决于相机、压缩方式、CPU 和并发设置。

## 与 LightCraft 的关系

任务书允许参考 [LightCraft](https://github.com/storytold/lightcraft)（Apache-2.0/MIT，审查提交 `25252399dbe948c3a1d876aca7dbe63d86a1be20`）的 RAW 思路。本项目：

- 核对了 LightCraft 的实际仓库、许可证和纯 Rust 自有 RAW 解码器架构；
- 没有复制或移植 LightCraft 代码，也没有引入其完整应用架构；
- 选择 FlashRaw 作为最小、可打包的 WASM RAW 解码组件，避免在 Node/Electron 中引入 Rust 工具链或大型外部应用；
- 保留 FlashRaw 的 MIT/Apache-2.0 许可证声明，详见 [LICENSES.md](LICENSES.md)。

## 测试

- `tests/raw.test.ts` 使用 CC0 的 Canon EOS D60 CRW 样本，验证真实 RAW 解码、导入、缩略图、本地评分、归一化裁切和全尺寸导出；原图哈希保持不变。
- `tests/cameraLook.test.ts` 验证从真实 CRW + 机内 JPEG 拟合 3×256 LUT、LUT 应用改变传感器像素，以及命名风格参数；`tests/fixtures/raw/README.md` 记录样本来源和 CC0 声明。

## 限制

- FlashRaw 覆盖约 2008/2016 个 raw.pixls.us 语料文件；极少数新机型/特殊格式可能不支持，此时会明确失败。
- RAW 的相机厂商色彩/白平衡映射与 Lightroom 不保证一致；本软件输出 sRGB，不承诺与 Lightroom 像素一致。
- 嵌入预览用于列表缩略图和相机外观 LUT 校准；若用户要求严格“缩略图也必须来自传感器解码”，可删除 `makeRawThumbnailBuffer` 的 preview 分支，但会牺牲网格加载速度和相机外观参考。
- 相机外观 LUT 依赖机内 JPEG；没有嵌入预览的 RAW 会自动回退为中性解码，界面选项仍可用，但没有相机匹配效果。
