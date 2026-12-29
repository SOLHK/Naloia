export const SITE = {
  brand: "Naloia",
  title: "Naloia — iOS 原生增强插件发布站",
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
    testBranch: "test",
    hostApp: "番茄小说",
    hostCompat: "适配 7.4.3 – 7.4.7",
    accent: "fanqiex",
    summary: "广告过滤、书架净化与原生液态玻璃界面，内置 240Hz 动态底栏与听书二级弹窗玻璃化。",
    highlights: ["广告与红点净化", "240Hz 动态底栏", "听书弹窗液态玻璃"],
    fallbackReleases: [
      {
        tag: "v2.0.3",
        name: "FanqieX 2.0.3",
        publishedAt: "2026-12-06T15:11:10Z",
        prerelease: false,
        channel: "stable",
        htmlUrl: "https://github.com/SOLHK/FanqieX/releases/tag/v2.0.3",
        body: "修复短剧进度条上下间距与留白问题，新增「显示短剧进度条小白点」开关；将互动按钮、顶部按钮与底栏尺寸统一为 0%–200% 百分比调节；整合番茄小说 7.4.7 深度适配与听书四项二级弹窗液态玻璃化。",
        assets: [
          { name: "FanqieX-2.0.3.dylib", size: 2022624 },
          { name: "FanqieX-2.0.3-rootless.deb", size: 943082 },
          { name: "FanqieX-2.0.3-rootful.deb", size: 943010 },
          { name: "FanqieX-2.0.3.framework.zip", size: 986389 },
          { name: "FanqieX-2.0.3.zip", size: 950889 }
        ]
      }
    ]
  },
  {
    id: "honggo",
    code: "HGO",
    name: "Honggo",
    repo: "SOLHK/Honggo",
    testBranch: "test",
    hostApp: "红果短剧",
    hostCompat: "iOS 15.0.1+ / arm64",
    accent: "honggo",
    summary: "去广告与原生液态玻璃界面增强，支持悬浮底栏、动作图标、字体导入与外观预设。",
    highlights: ["原生液态玻璃", "悬浮底栏与字体定制", "iPad 横屏与画中画"],
    fallbackReleases: [
      {
        tag: "v1.7.1-test",
        name: "Honggo 1.7.1 测试版 · iOS 27.2",
        publishedAt: "2026-12-13T05:45:52Z",
        prerelease: true,
        channel: "test",
        htmlUrl: "https://github.com/SOLHK/Honggo/releases/tag/v1.7.1-test",
        body: "修复开启拦截后，首页和剧集播放页右侧仍出现福利红包、金币倒计时悬浮挂件的问题。",
        assets: [
          { name: "Honggo-1.7.1.dylib", size: 2110000 }
        ]
      },
      {
        tag: "v1.6.2",
        name: "Honggo 1.6.2",
        publishedAt: "2026-12-07T17:28:07Z",
        prerelease: false,
        channel: "stable",
        htmlUrl: "https://github.com/SOLHK/Honggo/releases/tag/v1.6.2",
        body: "优化横屏左滑进入全集与切换频道的手势。修复平板横屏视频居中和进出全集时的画面跳动，改善画中画和评论排版。",
        assets: [
          { name: "Honggo-1.6.2.dylib", size: 2095000 }
        ]
      }
    ]
  },
  {
    id: "dye",
    code: "DYE",
    name: "Dye",
    repo: "SOLHK/DYe",
    testBranch: "test",
    hostApp: "抖音",
    hostCompat: "arm64 / arm64e · 41.2.0+",
    accent: "dye",
    summary: "TikTok / Siri AI 动态液态底栏、智能纯净模式、智能内容过滤与播放倍速控制。",
    highlights: ["120Hz 动态液态底栏", "智能纯净与内容过滤", "倍速记忆与信息复制"],
    fallbackReleases: [
      {
        tag: "Dye_2.5.5",
        name: "Dye 2.5.5",
        publishedAt: "2026-12-13T05:23:03Z",
        prerelease: true,
        channel: "test",
        htmlUrl: "https://github.com/SOLHK/DYe/releases/tag/Dye_2.5.5",
        body: "来自 test 分支的最新测试版构建，提供 arm64 与 arm64e 双架构独立 dylib。",
        assets: [
          { name: "Dye_arm64.dylib", size: 7180000 },
          { name: "Dye_arm64e.dylib", size: 7210000 }
        ]
      },
      {
        tag: "Dye_2.0.3",
        name: "Dye 2.0.3",
        publishedAt: "2026-12-04T14:46:26Z",
        prerelease: false,
        channel: "stable",
        htmlUrl: "https://github.com/SOLHK/DYe/releases/tag/Dye_2.0.3",
        body: "正式版整合包：包含 TikTok / Siri AI 动态 Dock、智能纯净模式 v2、智能内容过滤与完整越狱安装包。",
        assets: [
          { name: "Dye.dylib", size: 7155888 },
          { name: "Dye_2.0.3_arm64-rootless.deb", size: 1747376 },
          { name: "Dye_2.0.3_arm64e-roothide.deb", size: 1750458 },
          { name: "Dye_2.0.3_arm-rootful.deb", size: 1749172 }
        ]
      }
    ]
  },
  {
    id: "wechatstyle",
    code: "WCS",
    name: "WeChatStyle",
    repo: "SOLHK/WeChatStyle",
    testBranch: "test",
    hostApp: "微信",
    hostCompat: "基线 8.0.81 · iOS 26+",
    accent: "wechat",
    summary: "iOS 微信液态玻璃与手势增强，支持内容区全局滑动返回、强制 120Hz 与界面布局精修。",
    highlights: ["iOS 26 原生液态玻璃", "内容区全局滑动返回", "强制 120Hz 与相册净化"],
    fallbackReleases: [
      {
        tag: "v1.7.8",
        name: "WeChatStyle 1.7.8",
        publishedAt: "2026-12-12T07:52:07Z",
        prerelease: false,
        channel: "stable",
        htmlUrl: "https://github.com/SOLHK/WeChatStyle/releases/tag/v1.7.8",
        body: "修复「已登录设备」页面导航栏下方的异常横线，优化支付网页、首页搜索布局与回到前台时公众号预加载，提供 arm64 / arm64e 双架构独立 dylib。",
        assets: [
          { name: "WeChatStyle-1.7.8.dylib", size: 961520 }
        ]
      }
    ],
    fallbackTestBuild: {
      name: "WeChatStyle 1.8.0 (test)",
      tag: "test-1.8.0",
      publishedAt: "2026-12-13T05:11:46Z",
      runUrl: "https://github.com/SOLHK/WeChatStyle/actions?query=branch%3Atest",
      branchUrl: "https://github.com/SOLHK/WeChatStyle/tree/test",
      artifactName: "WeChatStyle-1.8.0-dylib.zip",
      size: 505872,
      proxyAvailable: false
    }
  }
];

const IGNORED_ASSET_RE = /(sha256|checksum|verification|build-environment|source-commit|^version$|\.txt$|\.json$|\.sig$|\.asc$)/i;
const IGNORED_ARTIFACT_RE = /(verification|evidence|report|logs?|debug|simulator)/i;

export function isInstallableAsset(name) {
  if (!name || typeof name !== "string") return false;
  if (IGNORED_ASSET_RE.test(name)) return false;
  return /\.(dylib|deb|zip|ipa|tar\.gz)$/i.test(name);
}

export function isPluginArtifact(name) {
  if (!name || typeof name !== "string") return false;
  if (IGNORED_ARTIFACT_RE.test(name)) return false;
  return true;
}

export function isTestRelease(raw) {
  if (!raw) return false;
  if (raw.prerelease) return true;
  const tag = String(raw.tag_name || raw.tag || "").toLowerCase();
  const target = String(raw.target_commitish || "").toLowerCase();
  return target === "test" || /(-test|beta|alpha|rc|pre)/i.test(tag);
}

export function classifyAsset(name) {
  const lower = String(name || "").toLowerCase();
  if (lower.endsWith(".dylib")) {
    if (lower.includes("arm64e")) {
      return { kind: "dylib-arm64e", label: "注入版 · arm64e", env: "arm64e / 隐根架构", priority: 2 };
    }
    if (lower.includes("arm64")) {
      return { kind: "dylib-arm64", label: "注入版 · arm64", env: "巨魔 / 自签 / 无根", priority: 1 };
    }
    return { kind: "dylib", label: "注入版 .dylib", env: "巨魔 / 自签注入", priority: 1 };
  }
  if (lower.endsWith(".deb")) {
    if (lower.includes("rootless")) {
      return { kind: "rootless", label: "Rootless .deb", env: "无根越狱", priority: 3 };
    }
    if (lower.includes("roothide")) {
      return { kind: "roothide", label: "Roothide .deb", env: "隐根越狱", priority: 4 };
    }
    if (lower.includes("rootful")) {
      return { kind: "rootful", label: "Rootful .deb", env: "有根越狱", priority: 5 };
    }
    return { kind: "deb", label: "越狱包 .deb", env: "越狱安装", priority: 6 };
  }
  if (lower.includes("framework") && lower.endsWith(".zip")) {
    return { kind: "framework", label: "Framework .zip", env: "框架注入", priority: 7 };
  }
  if (lower.endsWith(".zip") || lower.endsWith(".tar.gz")) {
    return { kind: "archive", label: "整合包 .zip", env: "压缩归档", priority: 8 };
  }
  return { kind: "other", label: "安装包", env: "通用", priority: 9 };
}

export function buildDownloadPath(pluginId, tag, filename) {
  return `/download/${encodeURIComponent(pluginId)}/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`;
}

export function buildArtifactDownloadPath(pluginId, artifactId, filename) {
  return `/download-artifact/${encodeURIComponent(pluginId)}/${encodeURIComponent(String(artifactId))}/${encodeURIComponent(filename)}`;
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

export function honggoReleaseNotes(body) {
  // Honggo separates its changelog from build metadata with a horizontal rule.
  const [changes] = body.split(/^---\s*$/m, 1);
  return changes.split(/\r?\n/)
    .filter(line => /\p{Script=Han}/u.test(line) && !/[A-Za-z]/.test(line))
    .join("\n").trim() || "该版本暂未提供中文更新日志。";
}

export function normalizeRelease(plugin, raw) {
  const body = typeof raw.body === "string" ? raw.body.trim() : "";
  const tag = raw.tag_name || raw.tag || "";
  const testFlag = isTestRelease(raw);
  return {
    tag,
    name: raw.name || tag,
    publishedAt: raw.published_at || raw.publishedAt || "",
    prerelease: testFlag,
    channel: testFlag ? "test" : "stable",
    sourceType: "release",
    htmlUrl: raw.html_url || raw.htmlUrl || `https://github.com/${plugin.repo}/releases/tag/${encodeURIComponent(tag)}`,
    body: plugin.id === "honggo" ? honggoReleaseNotes(body) : body,
    assets: normalizeAssets(plugin, tag, raw.assets)
  };
}

export function sortReleasesByDateDesc(releases) {
  return [...releases].sort((a, b) => {
    const ta = Date.parse(a.publishedAt || "") || 0;
    const tb = Date.parse(b.publishedAt || "") || 0;
    return tb - ta;
  });
}

export function selectChannelReleases(releases) {
  const sorted = sortReleasesByDateDesc(releases);
  const latestTest = sorted[0] || null;
  const latestStable = sorted.find((r) => r.channel === "stable") || latestTest;
  return { sorted, latestTest, latestStable };
}

export function buildPluginLinks(plugin) {
  const branch = plugin.testBranch || "test";
  return {
    repoUrl: `https://github.com/${plugin.repo}`,
    testBranchUrl: `https://github.com/${plugin.repo}/tree/${encodeURIComponent(branch)}`,
    releasesUrl: `https://github.com/${plugin.repo}/releases`,
    actionsUrl: `https://github.com/${plugin.repo}/actions?query=branch%3A${encodeURIComponent(branch)}`
  };
}

export function buildFallbackPluginData(plugin) {
  const rawReleases = plugin.fallbackReleases || [];
  const normalized = rawReleases.map((r) => normalizeRelease(plugin, r));
  const { sorted, latestTest, latestStable } = selectChannelReleases(normalized);
  const links = buildPluginLinks(plugin);

  return {
    id: plugin.id,
    code: plugin.code,
    name: plugin.name,
    repo: plugin.repo,
    testBranch: plugin.testBranch || "test",
    ...links,
    hostApp: plugin.hostApp,
    hostCompat: plugin.hostCompat,
    accent: plugin.accent,
    summary: plugin.summary,
    highlights: plugin.highlights,
    source: "fallback",
    latest: latestTest,
    latestTest,
    latestStable,
    testBuild: plugin.fallbackTestBuild || null,
    releases: sorted
  };
}
