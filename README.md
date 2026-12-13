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

## 本地测试与部署

```bash
npm test
npm run dev
npm run deploy
```

> 建议在 Cloudflare Workers 的 **设置 → 变量和机密** 中配置只读 `GITHUB_TOKEN`（Secret，具备 Public Repositories & Actions 只读权限），既可避免 GitHub 匿名 API 限流，也可启用 `test` 分支 Actions 产物直链下载。
