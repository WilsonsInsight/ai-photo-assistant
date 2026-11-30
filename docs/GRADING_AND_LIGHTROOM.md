# 调色方案、渲染与 Lightroom XMP

## 统一方案

`GradingPlan`（Schema 版本 1）由预览、软件内导出和 XMP 生成共同使用：

```json
{
  "schemaVersion": 1,
  "photoId": "…",
  "params": {
    "exposure": 0.55,
    "contrast": 22,
    "highlights": -20,
    "shadows": 18,
    "whites": 0,
    "blacks": 0,
    "temperature": 15,
    "tint": 0,
    "vibrance": 25,
    "saturation": 0,
    "clarity": 12,
    "dehaze": 0,
    "sharpness": 20,
    "noiseReduction": 0
  },
  "source": "ai",
  "styleName": null,
  "styleReason": "提升暗部与冷暖对比",
  "provider": "doubao",
  "model": "…",
  "usage": { "promptTokens": 1234, "completionTokens": 88, "totalTokens": 1322, "source": "actual" },
  "createdAt": "2026-11-23T01:00:00.000Z",
  "applied": false
}
```

`source` 为 `ai` / `style` / `manual` / `neutral`。生成方案不会改变照片状态；只有“应用”非中性方案才进入“已调色”。应用中性参数或撤销调色会回到“未调色”。

## 参数范围

| 参数 | 范围 | 单位/语义 |
| --- | ---: | --- |
| `exposure` | -2 .. 2 | EV |
| `contrast` | -100 .. 100 | 对比度 |
| `highlights` | -100 .. 100 | 高光 |
| `shadows` | -100 .. 100 | 阴影 |
| `whites` | -100 .. 100 | 白色 |
| `blacks` | -100 .. 100 | 黑色 |
| `temperature` | -100 .. 100 | 冷/暖偏移；XMP 映射为 6500K + value×55K，限制 2000K～12000K |
| `tint` | -100 .. 100 | 绿/洋红；XMP 写入 `value×1.5`，限制 -150～150 |
| `vibrance` | -100 .. 100 | 自然饱和度 |
| `saturation` | -100 .. 100 | 饱和度 |
| `clarity` | -100 .. 100 | 局部对比度（近似） |
| `dehaze` | -100 .. 100 | 近似去雾（全局反差 + 灰雾混合） |
| `sharpness` | 0 .. 100 | 非锐化遮罩；XMP `Sharpness = value×1.5` |
| `noiseReduction` | 0 .. 100 | 亮度降噪；XMP `LuminanceSmoothing` |

AI 输出经过严格 Zod Schema 校验：未知字段、非有限数值、越界值直接失败，不会静默忽略。当前引擎**不开放**曲线、HSL、局部蒙版，因此界面、渲染、XMP 中都不存在这些字段。

## 渲染顺序

`src/image/renderCore.ts` 是唯一管线：

```
解码 → EXIF Orientation 校正 → 可选裁切 → 相机外观 / 命名基础风格 → 调色 → 编码
```

- 预览与导出调用同一函数；预览只是 `maxEdge` 较小。
- 裁切坐标基于方向校正后的画面，按归一化比例换算成像素边界。
- 输出默认 sRGB，并嵌入 sRGB ICC Profile。
- 输出格式：JPEG（质量可调，4:4:4）、PNG、WebP；JPEG 默认质量 92。
- 导出的临时文件先写入同目录，fsync 后原子 rename；目标已存在时使用 `-1`、`-2` 后缀，不覆盖任何已有文件。
- RAW 由 FlashRaw 0.4.0（Rust/WASM）真实解码传感器数据；嵌入 JPEG 只用于列表缩略图和相机外观校准，评分、AI 分析、软件内预览和导出都使用真实 RAW 解码，不以嵌入 JPEG 作为输出图像源。

## 相机外观（Camera Matching）

RAW 默认外观是 `auto`：`CameraLookService` 在 worker 中读取机内中性/中尺寸 JPEG 预览，与 FlashRaw 中性传感器解码各缩放到 512×512 后，按 RGB 三个通道做分位数匹配，生成 3×256 LUT；渲染时把该 LUT 应用到传感器像素，再叠加 `GradingPlan`。LUT 以照片内容哈希缓存在 `camera_looks` 表；文件内容变化会删除缓存。

- `auto`：相机匹配（RAW）；JPEG 显示文件内嵌外观，不额外处理。
- `neutral`：RAW 使用中性传感器解码，移除相机外观；JPEG 无法无损移除内嵌外观，界面禁用该选项。
- `standard` / `landscape` / `portrait` / `vivid` / `monochrome`：以中性传感器画面为基础套用命名基础风格，再叠加调色。命名风格也写入 XMP 的等效参数；`auto` 的 LUT 无法编码成 Camera Raw 参数，因此不写入 XMP。
- 这不是 Lightroom Camera Matching 配置文件的逐像素复刻；它是本机机内 JPEG 与传感器画面的经验校准。

## 调色实现说明

为避免“界面有参数、导出静默忽略”，14 个参数都进入实际像素处理：

- 曝光在近似线性光下换算；
- 对比度、高光、阴影、白色、黑色组成 256 项色调 LUT；
- 色温使用 6500K 基准的黑体 RGB 增益，色调调整绿/洋红增益；
- 去雾为全局近似（提高中低亮度反差并混合灰雾），不是物理大气散射模型；
- 清晰度为亮度局部对比度；锐化为亮度非锐化遮罩；降噪为 3×3 混合。

文档不声称与 Lightroom 像素一致。XMP 只保证把同一份参数转换为 Camera Raw 可识别的字段。

## Lightroom 预设

XMP 生成在 `src/grading/xmp.ts`，使用 Camera Raw 命名空间：

```
crs:PresetType="Normal" / Cluster / UUID
crs:SupportsAmount / SupportsColor / SupportsMonochrome
crs:SupportsHighDynamicRange / SupportsNormalDynamicRange
crs:SupportsSceneReferred / SupportsOutputReferred
crs:Version="15.0" / ProcessVersion="15.4" / HasSettings="True"
crs:Exposure2012 / Contrast2012 / Highlights2012 / Shadows2012 / Whites2012 / Blacks2012
crs:Vibrance / Saturation / Clarity2012 / Dehaze
crs:Sharpness / LuminanceSmoothing
crs:WhiteBalance="Custom" / Temperature / Tint（有白平衡偏移时）
```

只写入非默认参数。安装流程：

1. 用户在设置中输入/选择 Lightroom 版本，并授权预设目录（Windows 原生目录选择框）。
2. 服务端确认目录存在且为目录。
3. 写入唯一命名的 `.xmp`（临时文件 + 原子替换）。
4. **重新读取目标文件**，逐项校验所有非默认属性与 UUID。
5. 返回 `installed_file_verified` 与完整路径；界面提示“若 Lightroom 正在运行需重启或刷新预设面板”。

**实机验证情况：Adobe Lightroom Classic 15.0（ProductVersion 15.0）已验证。** 在 2026-11-23 的测试中，生成的 XMP 可在 Lightroom 中导入，出现在 `AI Photo Assistant` 分组下，并成功应用到照片（曝光 +0.40、对比度 +15）。其他版本未实机验证；文档不声称兼容所有版本。文件夹安装后，Lightroom 若已在运行，通常需要重启或刷新预设面板；本软件不声称 Lightroom 会自动加载。

XMP 写入的绝对色温可能与 Lightroom 对特定相机机型的白平衡映射显示值不同，这是 Camera Raw/相机配置文件的行为；不承诺像素一致。

## 预览缓存

预览缓存键包含：照片内容哈希、完整参数、裁切矩形、最大边、相机外观模式、相机 LUT 内容、缓存版本。文件内容、外观或任一参数变化都会生成新缓存。预览输出为 JPEG，仅用于屏幕显示；最终导出始终从原图（或完整支持的解码源）重新处理。
