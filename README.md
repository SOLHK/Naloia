# Naloia

Naloia iOS 插件官方发布站，托管于 Cloudflare Workers（Static Assets + Worker API），自动同步 GitHub Releases 并提供插件直链代理下载。

## 已收录插件

- **FanqieX**（番茄小说）— [SOLHK/FanqieX](https://github.com/SOLHK/FanqieX)
- **Honggo**（红果短剧）— [SOLHK/Honggo](https://github.com/SOLHK/Honggo)
- **Dye**（抖音）— [SOLHK/DYe](https://github.com/SOLHK/DYe)
- **WeChatStyle**（微信）— [SOLHK/WeChatStyle](https://github.com/SOLHK/WeChatStyle)

## 官方频道与交流群

- Telegram 官方频道：[@Naloiafeed](https://t.me/Naloiafeed)
- Telegram 交流群：[@naloiachat](https://t.me/naloiachat)

## 架构说明

- `src/plugins.js`：插件清单、安装包分类规则与离线兜底快照。新增插件只需在此处追加配置。
- `src/worker.js`：
  - `GET /api/releases`：并发拉取所有插件的 GitHub Releases（边缘缓存 5 分钟），自动过滤校验文件，按 `.dylib` / `Rootless` / `Roothide` / `Rootful` / `.zip` 归类。
  - `GET /download/:plugin/:tag/:filename`：严格校验插件白名单与合法文件名，流式代理 GitHub Release 安装包下载。
- `public/`：静态官网页面与样式。

## 本地测试与部署

```bash
npm test
npm run dev
npm run deploy
```

> 可选：在 Cloudflare Workers 环境变量中配置只读 `GITHUB_TOKEN`（Secret）以获得更高的 GitHub API 速率限制。
