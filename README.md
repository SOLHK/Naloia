# Naloia

Naloia iOS 插件官方发布站，托管于 Cloudflare Workers（Static Assets + Worker API），默认对接各仓库 `test` 分支最新构建与 GitHub Releases，提供高速直链代理下载。

## 已收录插件

- **FanqieX**（番茄小说）— [SOLHK/FanqieX](https://github.com/SOLHK/FanqieX) · [`test` 分支](https://github.com/SOLHK/FanqieX/tree/test)
- **Honggo**（红果短剧）— [SOLHK/Honggo](https://github.com/SOLHK/Honggo) · [`test` 分支](https://github.com/SOLHK/Honggo/tree/test)
- **Dye**（抖音）— [SOLHK/DYe](https://github.com/SOLHK/DYe) · [`test` 分支](https://github.com/SOLHK/DYe/tree/test)
- **WeChatStyle**（微信）— [SOLHK/WeChatStyle](https://github.com/SOLHK/WeChatStyle) · [`test` 分支](https://github.com/SOLHK/WeChatStyle/tree/test)

## 官方频道与交流群

- Telegram 官方频道：[@Naloiafeed](https://t.me/Naloiafeed)
- Telegram 交流群：[@naloiachat](https://t.me/naloiachat)

## 核心特性

- **Test 最新通道优先 + 正式版切换**：默认展示各仓库 `test` 分支最新测试构建（包括 Pre-release 与更新版本的 GitHub Actions 产物），同时支持一键切回 `正式版`（`main` 分支 Releases）。
- **iOS 原生视觉与交互**：浅色瓷白 + 深色曜黑双主题、液态玻璃吸顶导航、滑动分段控制、同心圆角 Frame 插件卡、桌面右侧悬浮抽屉 / 移动端底部 Sheet、`⌘K` 快捷检索与一键复制直链。
- **安全代理下载**：
  - `GET /api/releases`：聚合 GitHub Releases 与 `test` 分支最新 Actions 构建（边缘缓存 4 分钟），过滤校验文件，自动识别 `arm64` / `arm64e` `.dylib` 与 `Rootless` / `Roothide` / `Rootful` `.deb`。
  - `GET /download/:plugin/:tag/:filename`：严格白名单校验并流式代理 Release 安装包下载。
  - `GET /download-artifact/:plugin/:artifactId/:filename`：配置只读 `GITHUB_TOKEN` Secret（含 `actions:read`）后，支持直接代理下载 `test` 分支最新 Actions 产物（如 `WeChatStyle 1.8.0`）。

- **反馈与功能需求看板**（[src/feedback.js](src/feedback.js)、[migrations/0001_feedback.sql](migrations/0001_feedback.sql)）：
  - 普通用户免登录即可提交 **Bug 反馈**（支持拖拽上传截图、MP4/MOV 录屏视频、`.log`/`.ips`/`.crash`/`.zip` 日志，单个 ≤ 25 MB，最多 6 个）或 **功能需求**。
  - 开发者使用 `ADMIN_PASSWORD` 口令登录（HMAC-SHA256 签名 `HttpOnly` Cookie），可在看板与详情抽屉中直接审核状态（待审核 / 已采纳·计划开发 / 开发中 / 已修复 / 不予开发）、填写公开开发者回复或删除记录（自动清理 R2 附件）。
  - 附件接口 `GET /api/feedback/media/*` 原生支持 HTTP Range（`206 Partial Content`），iOS Safari / 桌面浏览器可直接流畅播放上传的视频录屏。

## Cloudflare 绑定配置（启用反馈与附件上传）

在 Cloudflare Dashboard → **Workers 和 Pages → `naloia` → 设置** 中配置以下三项（无需手动建表，首次访问自动初始化 D1 表结构）：

1. **绑定 → 添加 → D1 数据库**：变量名填 `DB`，关联新建的 D1 数据库（如 `naloia-feedback`）。
2. **绑定 → 添加 → R2 存储桶**：变量名填 `FEEDBACK_BUCKET`，关联新建的 R2 存储桶（如 `naloia-uploads`）。
3. **变量和机密 → 添加 → 机密（Secret）**：名称填 `ADMIN_PASSWORD`，值填你自己的开发者审核口令。

## 本地测试与部署

```bash
npm test
npm run dev
npm run deploy
```

> 建议在 Cloudflare Workers 的 **设置 → 变量和机密** 中配置只读 `GITHUB_TOKEN`（Secret，具备 Public Repositories & Actions 只读权限），既可避免 GitHub 匿名 API 限流，也可启用 `test` 分支 Actions 产物直链下载。
