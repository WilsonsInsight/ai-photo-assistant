# Privacy

## 原图

- 应用只读取原始照片，不会移动、重命名、覆盖或删除原图。
- 评分、预览、调色、裁切和导出都写入应用数据目录或用户明确选择的导出目录。

## 本地数据

默认数据目录：

- 源码运行：`./data`
- 桌面版：`%APPDATA%\AI Photo Assistant\data`

其中包含 SQLite 数据库、缩略图、预览缓存、日志和密钥文件。删除该目录会清除应用数据，但不会影响原图。

## AI Provider

本地评分完全离线。使用 AI 评分、AI 标签、AI 调色、AI 裁切、风格推荐或朋友圈文案时：

- 应用会把当前照片缩放到最长边 1560px 的临时 JPEG 发送给所选 Provider；
- 临时文件在调用结束后删除；
- GPS 与 EXIF 不会主动转发；
- 豆包桌面版使用本机登录账号；OpenCode Go 使用配置的 API Key；
- 第三方 Provider 的数据处理受其各自服务条款与隐私政策约束。

## 密钥

OpenCode API Key 使用 Windows DPAPI（当前用户）或本地 AES-256-GCM 密钥文件加密保存。密钥不会回显、不会写入日志，也不会进入示例配置或导出文件。

## 遥测

本项目不包含遥测、账号系统、云端同步或广告 SDK。

## 联系

隐私问题请通过仓库的 GitHub Issues 或 Security Advisories 联系维护者。
