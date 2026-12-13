export const SITE = {
  brand: "Naloia",
  title: "Naloia — iOS 插件发布站",
  githubOrg: "https://github.com/SOLHK",
  telegramChannel: "https://t.me/Naloiafeed",
  telegramChannelHandle: "@Naloiafeed",
  telegramChat: "https://t.me/naloiachat",
  telegramChatHandle: "@naloiachat"
};

export const PLUGINS = [
  {
    id: "fanqiex",
    code: "FQX",
    name: "FanqieX",
    repo: "SOLHK/FanqieX",
    hostApp: "番茄小说",
    hostCompat: "7.4.3 至 7.4.7",
    swatch: "fanqie",
    summary: "广告过滤、书架净化与原生液态玻璃界面，内置 240Hz 动态 Dock 与听书二级弹窗玻璃化。",
    highlights: [
      "精准广告过滤与红点净化",
      "240Hz 动态收缩底栏（TikTok / Siri AI）",
      "听书四项二级弹窗液态玻璃与外观调节"
    ],
    fallbackRelease: {
      tag: "v2.0.3",
      name: "FanqieX 2.0.3",
      publishedAt: "2026-12-06T15:11:10Z",
      prerelease: false,
      htmlUrl: "https://github.com/SOLHK/FanqieX/releases/tag/v2.0.3",
      body: "修复短剧进度条上下间距与留白问题，新增显示短剧进度条小白点开关，统一互动按钮与外观尺寸滑块为 0%–200% 百分比调节，并整合番茄小说 7.4.7 深度适配与听书二级弹窗玻璃化。",
      assets: [
        { name: "FanqieX-2.0.3.dylib", size: 2022624 },
        { name: "FanqieX-2.0.3-rootless.deb", size: 943082 },
        { name: "FanqieX-2.0.3-rootful.deb", size: 943010 },
        { name: "FanqieX-2.0.3.framework.zip", size: 986389 },
        { name: "FanqieX-2.0.3.zip", size: 950889 }
      ]
    }
  },
  {
    id: "honggo",
    code: "HGO",
    name: "Honggo",
    repo: "SOLHK/Honggo",
    hostApp: "红果短剧",
    hostCompat: "iOS 15.0.1+ · arm64",
    swatch: "honggo",
    summary: "红果短剧去广告与原生液态玻璃增强，支持悬浮底栏、动作图标、字体导入与外观预设。",
    highlights: [
      "原生液态玻璃，低版本自动磨砂回退",
      "悬浮底栏、播放页控件与图标/字体定制",
      "iPad 横屏居中与画中画场景隔离"
    ],
    fallbackRelease: {
      tag: "v1.6.2",
      name: "Honggo 1.6.2",
      publishedAt: "2026-12-07T17:28:07Z",
      prerelease: false,
      htmlUrl: "https://github.com/SOLHK/Honggo/releases/tag/v1.6.2",
      body: "保留横屏左滑进入全集与频道切换协调、iPad 横屏视频居中与进出全集过渡修正、画中画与后台场景隔离，以及评论排版、玻璃与广告适配。",
      assets: [
        { name: "Honggo-1.6.2.dylib", size: 2095000 }
      ]
    }
  },
  {
    id: "dye",
    code: "DYE",
    name: "Dye",
    repo: "SOLHK/DYe",
    hostApp: "抖音",
    hostCompat: "适配 41.2.0+",
    swatch: "dye",
    summary: "TikTok / Siri AI 动态液态 Dock、智能纯净模式、智能内容过滤与播放控制增强。",
    highlights: [
      "TikTok & Siri AI 120Hz 动态液态 Dock",
      "智能纯净模式（原生 / 轻量 / 沉浸 / 自定义）",
      "智能内容过滤、倍速记忆与作品信息复制"
    ],
    fallbackRelease: {
      tag: "Dye_2.0.3",
      name: "Dye 2.0.3",
      publishedAt: "2026-12-04T14:46:26Z",
      prerelease: false,
      htmlUrl: "https://github.com/SOLHK/DYe/releases/tag/Dye_2.0.3",
      body: "包含 TikTok / Siri AI 动态 Dock 画面抖动专项修复与纯 GPU 平移重构、智能纯净模式 v2、智能内容过滤、智能播放控制与作品信息复制。",
      assets: [
        { name: "Dye.dylib", size: 7155888 },
        { name: "Dye_2.0.3_arm64-rootless.deb", size: 1747376 },
        { name: "Dye_2.0.3_arm64e-roothide.deb", size: 1750458 },
        { name: "Dye_2.0.3_arm-rootful.deb", size: 1749172 }
      ]
    }
  },
  {
    id: "wechatstyle",
    code: "WCS",
    name: "WeChatStyle",
    repo: "SOLHK/WeChatStyle",
    hostApp: "微信",
    hostCompat: "基线 8.0.81 · iOS 26+",
    swatch: "wechat",
    summary: "iOS 微信液态玻璃与手势交互增强，支持内容区全局滑动返回、120Hz 与界面布局优化。",
    highlights: [
      "iOS 26 原生液态玻璃与低版本仿液态样式",
      "聊天、朋友圈、搜索与小程序内容区滑动返回",
      "可选强制 120Hz、相册提示净化与日志导出"
    ],
    fallbackRelease: {
      tag: "v1.7.8",
      name: "WeChatStyle 1.7.8",
      publishedAt: "2026-12-12T07:52:07Z",
      prerelease: false,
      htmlUrl: "https://github.com/SOLHK/WeChatStyle/releases/tag/v1.7.8",
      body: "修复「已登录设备」页面导航栏下方的异常横线，包含支付网页、首页搜索布局与回到前台时公众号预加载调整，提供 arm64 / arm64e 双架构独立 dylib。",
      assets: [
        { name: "WeChatStyle-1.7.8.dylib", size: 961520 }
      ]
    }
  }
];

const IGNORED_ASSET_RE = /(sha256|checksum|verification|build-environment|source-commit|^version$|\.txt$|\.json$|\.sig$|\.asc$)/i;

export function isInstallableAsset(name) {
  if (!name || typeof name !== "string") return false;
  if (IGNORED_ASSET_RE.test(name)) return false;
  return /\.(dylib|deb|zip|ipa|tar\.gz)$/i.test(name);
}

export function classifyAsset(name) {
  const lower = String(name || "").toLowerCase();
  if (lower.endsWith(".dylib")) {
    return { kind: "dylib", label: "注入版 .dylib", env: "巨魔 / 自签注入", priority: 1 };
  }
  if (lower.endsWith(".deb")) {
    if (lower.includes("rootless")) {
      return { kind: "rootless", label: "Rootless .deb", env: "无根越狱", priority: 2 };
    }
    if (lower.includes("roothide")) {
      return { kind: "roothide", label: "Roothide .deb", env: "隐根越狱", priority: 3 };
    }
    if (lower.includes("rootful")) {
      return { kind: "rootful", label: "Rootful .deb", env: "有根越狱", priority: 4 };
    }
    return { kind: "deb", label: "越狱包 .deb", env: "越狱安装", priority: 5 };
  }
  if (lower.includes("framework") && lower.endsWith(".zip")) {
    return { kind: "framework", label: "Framework .zip", env: "框架注入", priority: 6 };
  }
  if (lower.endsWith(".zip") || lower.endsWith(".tar.gz")) {
    return { kind: "archive", label: "整合包 .zip", env: "压缩归档", priority: 7 };
  }
  return { kind: "other", label: "安装包", env: "通用", priority: 9 };
}

export function buildDownloadPath(pluginId, tag, filename) {
  return `/download/${encodeURIComponent(pluginId)}/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
}

export function normalizeAssets(plugin, tag, rawAssets) {
  return (rawAssets || [])
    .filter((a) => isInstallableAsset(a.name))
    .map((a) => {
      const meta = classifyAsset(a.name);
      return {
        name: a.name,
        size: Number(a.size) || 0,
        kind: meta.kind,
        label: meta.label,
        env: meta.env,
        priority: meta.priority,
        proxyUrl: buildDownloadPath(plugin.id, tag, a.name),
        githubUrl: a.browser_download_url || `https://github.com/${plugin.repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(a.name)}`
      };
    })
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
}

export function normalizeRelease(plugin, raw) {
  const tag = raw.tag_name || raw.tag || "";
  return {
    tag,
    name: raw.name || tag,
    publishedAt: raw.published_at || raw.publishedAt || "",
    prerelease: Boolean(raw.prerelease),
    htmlUrl: raw.html_url || raw.htmlUrl || `https://github.com/${plugin.repo}/releases/tag/${encodeURIComponent(tag)}`,
    body: typeof raw.body === "string" ? raw.body.trim() : "",
    assets: normalizeAssets(plugin, tag, raw.assets)
  };
}

export function buildFallbackPluginData(plugin) {
  const release = normalizeRelease(plugin, plugin.fallbackRelease);
  return {
    id: plugin.id,
    code: plugin.code,
    name: plugin.name,
    repo: plugin.repo,
    repoUrl: `https://github.com/${plugin.repo}`,
    hostApp: plugin.hostApp,
    hostCompat: plugin.hostCompat,
    swatch: plugin.swatch,
    summary: plugin.summary,
    highlights: plugin.highlights,
    source: "fallback",
    latest: release,
    releases: [release]
  };
}
