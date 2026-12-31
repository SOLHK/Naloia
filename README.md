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

- 红果短剧插件的更新日志只展示对应版本的中文改动，省略构建说明和提交编号。

- **反馈与功能需求看板**（[src/feedback.js](src/feedback.js)、[migrations/0001_feedback.sql](migrations/0001_feedback.sql)）：
  - 免登录提交 **Bug 反馈** 时，必须附上经脱敏的诊断日志（UTF-8 或 UTF-16 的 LOG/TXT/JSON/JSONL/NDJSON 或 IPS/CRASH 崩溃报告）。截图、录屏、ZIP 可作补充，建议先解压 DYe 包，上传 diagnostics 中与故障有关的 JSON 或 JSONL。单个 ≤ 25 MB，最多 6 个。**功能需求** 无需日志。
  - Worker 上传时限量检查文本（最多 256 KiB，大文件取首尾）或 DYe 原包内的 crash-session.json，提交时核对 R2 的上传凭证和校验标记。缺日志和明显无效的 Bug 返回 400，不建单。仅有疑似诊断内容或可识别的 DYe 原包时，允许提交并显示「日志待人工核实」，不自动领取或驳回。缺少校验标记或附件已过期的旧工单保留原记录，交由人工核对，不自动领取。
  - 开发者可在详情中将反馈设为待确认、待补充、已确认、开发中、待发布、已完成、驳回或已关闭。历史状态与处理记录在读取和筛选时自动归并。
  - 开发者工作台依次显示待确认、待补充、其他处理中（已确认、开发中、待发布）的反馈，各组内最早提交的优先，满 3 天显示已提交天数。已完成、驳回和已关闭的反馈按提交时间从新到旧排在后面。工作台每页显示 100 条，修改备注和补传附件不会刷新排名。普通用户仍按最近更新查看进展。
  - 已完成的反馈向所有访客展示标题、分类、插件和进度。原始正文、附件、联系方式和处理记录仍按工单权限访问。
  - 附件接口 `GET /api/feedback/media/*` 原生支持 HTTP Range（`206 Partial Content`），iOS Safari / 桌面浏览器可直接流畅播放上传的视频录屏。
  - Cloudflare Cron 每天 19:00 UTC 清理提交超过 10 天的工单附件。工单文字和处理记录会保留，开发者也可在工作台二次确认后手动清理。
  - 网站提供微信和支付宝自愿赞赏。支付宝二维码通过随站部署的 `qr-creator` 1.0.0 从收款链接生成，插件免费使用。

## Cloudflare 绑定配置（启用反馈与附件上传）

在 Cloudflare Dashboard → **Workers 和 Pages → `naloia` → 设置** 中配置以下三项（无需手动建表，首次访问自动初始化 D1 表结构）：

1. **绑定 → 添加 → D1 数据库**：变量名填 `DB`，关联新建的 D1 数据库（如 `naloia-feedback`）。
2. **绑定 → 添加 → R2 存储桶**：变量名填 `FEEDBACK_BUCKET`，关联新建的 R2 存储桶（如 `naloia-uploads`）。
3. **变量和机密 → 添加 → 机密（Secret）**：名称填 `ADMIN_PASSWORD`，值填你自己的开发者审核口令。

## 本地测试与部署

使用 Node.js 24 运行测试。测试使用内存 SQLite 和模拟 R2。

```bash
npm test
npm run dev
npm run deploy
```

> 建议在 Cloudflare Workers 的 **设置 → 变量和机密** 中配置只读 `GITHUB_TOKEN`（Secret，具备 Public Repositories & Actions 只读权限），既可避免 GitHub 匿名 API 限流，也可启用 `test` 分支 Actions 产物直链下载。

## 开发者视频工具

登录现有开发者工作台，展开「视频解析与下载」（也可通过快捷搜索进入）。
解析和下载接口每次均验证签名开发者会话，响应不缓存。不限制公网 HTTP(S) 域名，旧 `VIDEO_ALLOWED_HOSTS` 配置不再使用。每次重定向都会校验 URL；生产 Cloudflare Workers 启用 `global_fetch_strictly_public`，依赖平台出站 IP 防护阻止私网和内部 IP。仅在可信本地环境使用 wrangler dev，不向公网暴露本地开发服务器。
支持网页 video/source、MP4、WebM、MOV、MKV、AVI、TS 等直链及 M3U8 点播。HLS 支持普通 MPEG-TS、标准 AES-128（来源正常提供密钥时）、多清晰度主清单（无分离音轨），按批次下载，在浏览器中自动转封装为 MP4。TS 直链也自动生成 MP4，输入上限 256 MB。暂不支持 DRM、直播、fMP4、独立音轨、字节范围或不连续分片。


支持直接粘贴完整的抖音等平台分享文案（自动提取 URL）、短链接安全重定向及网页公开 VideoObject JSON-LD 元数据。M3U8 优先使用用户浏览器的标准无凭证 CORS 请求读取清单和下载；单个分片请求失败时，可由开发者专属 Worker 接口尝试中转该分片，不要求 Worker 重复获得清单。两种通道均失败时会明确显示错误，并可打开原始链接。平台未公开视频直链时不调用私有接口或绕过平台限制。iOS 若拦截自动下载，可点击“保存 MP4 视频”保存同一文件。转封装仅在下载时加载同源 Worker，保留主视频和主音轨，不重新编码。编码不兼容时提示失败。使用 [Mediabunny 1.66.8](https://www.npmjs.com/package/mediabunny/v/1.66.8) 发行包原版 `dist/bundles/mediabunny.min.mjs`，源码见同版本 npm 包的 `src/`，许可见 `public/vendor/mediabunny.LICENSE`。

抖音公开网页数据解析方案参考 [xyz5020/shortcut-downloader](https://github.com/xyz5020/shortcut-downloader) 和 [bitabc/douyin-parser](https://github.com/bitabc/douyin-parser)。独立实现读取公开 ROUTER_DATA、RENDER_DATA 等内嵌 JSON，仅提取目标作品视频对象中明确存在的地址，不执行网页 JavaScript、不改写水印地址、不调用私有签名接口。开发者工具显示前端版本，并校验后端版本以便确认部署一致。

视频下载加速（20261226.1）：浏览器同时下载最多 6 个 HLS 分片；服务器每批最多并发 3 个来源请求，网页最多并发 2 个服务器批次。共享 AES-128 密钥请求，临时网络错误最多重试一次，始终按清单顺序合并并实时显示完成比例与平均速度。保留开发者身份校验、直连/中转回退、256 MB 网页合并上限，以及普通视频文件的流式下载。

视频下载并发和批次（20261227.1）：正常网络浏览器最多并发 8 个分片、网页最多并发 3 个服务器批次（每批最多 3 个来源请求）；节流时主动降并发并尊重 Retry-After。服务端首次解析 M3U8 时签发 10 分钟有效的分批凭证，正常下载无需每批重新获取清单；凭证过期、尺寸超限或临时签名轮换可回退至原有清单指纹校验流程。不跨会话缓存视频源地址、不改变鉴权/公网 URL 校验、TS 顺序或 256 MB 合并限制。CORS/网络错误的来源短时记忆仅在当次下载内生效。

视频下载选路（20261230.2）：普通网络下每 3 秒检查直连速度。低于 1 MiB/s 且有待下载分片时，用下一个分片测试已登录的服务器中转。中转单路速度高出直连单路 25% 以上时，最多分配 4 路中转，直连与中转合计最多 9 路。慢中转停止接收新分片，省流量、弱网模式和来源限流时不主动测速。直连分片连续 25 秒未收到数据才超时。进度包含接收中的直连字节，速度按最近约 2 秒的传输量更新。

## 本地 Codex 直推 test 的工单同步

在 Dot 巡检工作台完成浏览器配对。旧会话没有配对来源标记，原有功能仍可使用。使用本地入口前，请先结束原会话中的任务，再退出并重新配对，由所有者核对设备标识并授权。密钥直登和 Bearer 调用不能登记本地修复。

- 对已获所有者明确授权直推 test 的任务，核对工单和插件后，展开「登记本地 Codex 修复或补录测试包」。实际开始时填写本地线程 ID、最初的 test 完整 SHA 和授权消息 ID。核对真实模型、推理与服务档位后登记。工作台会记入当日领取额度，并将工单更新为本地修复中。
- 用同一配对会话更新进度，或提交推送后的 40 位 SHA、三段版本、改动和验证事实。每次有效更新续期一小时，变化或过期的任务不能抢占。构建中或构建未通过时，待 GitHub 状态发生变化后再同步。此入口不自动轮询本地任务。
- 已出包且从未领取的工单可直接补录。曾领取的任务仅支持无代码复核、所有者批准重新排队且无失败、回滚或交付记录的情况。请另行核对本次直推的单独授权消息 ID。系统核对连续审计、当前修订和审批后的 test 构建，保留原审批、领取次数及附件权限。第三次失败也会转为复核，故已领取三次及以上的旧任务不开放补录。对不在自动列表中的历史任务，按开发者工作台的任务编号、修订、工单编号与插件单笔补录。补录不会领取、派发、读取日志或补写开始时间。
- 线程、授权消息和验证说明来自配对操作者的确认。Worker 只读核对 test 历史、版本变化、推送工作流、预发布标签与安装包，WeChatStyle 按对应构建产物核对。出包后显示待真机验收，不授予审批、合并或发布权限。用户可在「我的进度」查看状态和记录。
