const state = {
  plugins: [],
  channel: "test", // "test" (default: GitHub test branch latest) | "stable"
  activeSheetPluginId: null,
  selectedTagByPlugin: {},
  previousFocusEl: null,
  cmdOpen: false,
  cmdQuery: "",
  cmdIndex: 0,
  toastCounter: 0,
  toastTimer: null
};

const ICON_SVG = {
  fanqiex: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>`,
  honggo: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`,
  dye: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`,
  wechat: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`
};

const DOWNLOAD_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>`;
const COPY_ICON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return "";
  if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${Math.round(num / 1024)} KB`;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null) continue;
    if (k === "className") {
      node.className = v;
    } else if (k === "textContent") {
      node.textContent = v;
    } else if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    if (typeof child === "string") {
      node.appendChild(document.createTextNode(child));
    } else {
      node.appendChild(child);
    }
  }
  return node;
}

function setSvg(container, svgMarkup) {
  container.innerHTML = svgMarkup;
}

function showToast(message) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  state.toastCounter += 1;
  toast.textContent = message;
  toast.setAttribute("data-visible", "true");
  toast.classList.remove("toast--pop-odd", "toast--pop-even");
  void toast.offsetWidth;
  toast.classList.add(state.toastCounter % 2 === 1 ? "toast--pop-odd" : "toast--pop-even");

  if (state.toastTimer) window.clearTimeout(state.toastTimer);
  state.toastTimer = window.setTimeout(() => {
    toast.setAttribute("data-visible", "false");
  }, 2400);
}

/* ==========================================================================
   Theme Switcher
   ========================================================================== */
function getCurrentTheme() {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

function applyTheme(theme, announce = false) {
  if (announce) {
    document.documentElement.classList.add("theme-switching");
  }
  document.documentElement.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("naloia-theme", theme);
  } catch {}
  const sun = document.getElementById("theme-icon-sun");
  const moon = document.getElementById("theme-icon-moon");
  if (sun && moon) {
    sun.hidden = theme === "light";
    moon.hidden = theme === "dark";
  }
  if (announce) {
    void document.documentElement.offsetWidth;
    requestAnimationFrame(() => {
      document.documentElement.classList.remove("theme-switching");
    });
    showToast(theme === "dark" ? "已切换深色外观" : "已切换浅色外观");
  }
}

function initThemeToggle() {
  applyTheme(getCurrentTheme(), false);
  const btn = document.getElementById("theme-toggle-btn");
  if (btn) {
    btn.addEventListener("click", () => {
      applyTheme(getCurrentTheme() === "dark" ? "light" : "dark", true);
    });
  }
}

/* ==========================================================================
   Sliding Segmented Control (Channel: test vs stable)
   ========================================================================== */
function updateSegmentIndicator() {
  const seg = document.getElementById("channel-segmented");
  const indicator = document.getElementById("channel-indicator");
  if (!seg || !indicator) return;
  const activeBtn = seg.querySelector('.segmented__btn[aria-pressed="true"]');
  if (!activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function setChannel(nextChannel) {
  if (nextChannel !== "test" && nextChannel !== "stable") return;
  state.channel = nextChannel;

  const seg = document.getElementById("channel-segmented");
  if (seg) {
    for (const btn of seg.querySelectorAll(".segmented__btn")) {
      const pressed = btn.getAttribute("data-channel") === nextChannel;
      btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    }
  }
  updateSegmentIndicator();

  const subtitle = document.getElementById("plugins-subtitle");
  if (subtitle) {
    subtitle.textContent =
      nextChannel === "test"
        ? "当前展示各插件 test 分支最新构建，点击「全部安装包与日志」可切换历史版本或获取越狱 .deb。"
        : "当前展示各插件最新正式版（main 分支 Releases），稳定适配日常使用。";
  }

  renderPluginGrid();
}

function initSegmentedControl() {
  const seg = document.getElementById("channel-segmented");
  if (!seg) return;
  seg.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-channel]");
    if (!btn) return;
    setChannel(btn.getAttribute("data-channel"));
  });
  requestAnimationFrame(updateSegmentIndicator);
  window.addEventListener("resize", updateSegmentIndicator);
}

/* ==========================================================================
   Release helpers & Card Rendering
   ========================================================================== */
function getReleaseForChannel(plugin, channel = state.channel) {
  if (channel === "stable") {
    return plugin.latestStable || plugin.latest || (plugin.releases && plugin.releases[0]) || null;
  }
  return plugin.latestTest || plugin.latest || (plugin.releases && plugin.releases[0]) || null;
}

function getPrimaryAsset(release) {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) return null;
  return release.assets[0];
}

function summarizePackageKinds(release) {
  if (!release || !Array.isArray(release.assets) || release.assets.length === 0) {
    return "前往 GitHub 查看包列表";
  }
  const labels = [];
  for (const a of release.assets) {
    if (a.kind === "dylib-arm64") labels.push("arm64 .dylib");
    else if (a.kind === "dylib-arm64e") labels.push("arm64e .dylib");
    else if (a.kind === "dylib") labels.push(".dylib");
    else if (a.kind === "rootless") labels.push("Rootless");
    else if (a.kind === "roothide") labels.push("Roothide");
    else if (a.kind === "rootful") labels.push("Rootful");
    else if (a.kind === "framework") labels.push("Framework");
    else if (a.kind === "archive") labels.push(".zip");
  }
  const unique = [...new Set(labels)];
  return `含 ${unique.join(" / ")}`;
}

function renderPluginCard(plugin) {
  const release = getReleaseForChannel(plugin, state.channel);
  const primary = getPrimaryAsset(release);
  const isTest = Boolean(release && release.channel === "test");

  const iconTile = el("div", {
    className: `app-tile app-tile--${plugin.accent}`,
    "aria-hidden": "true"
  });
  setSvg(iconTile, ICON_SVG[plugin.accent] || ICON_SVG.fanqiex);

  const versionChip = el("span", {
    className: isTest ? "version-chip version-chip--test" : "version-chip version-chip--stable",
    textContent: release ? release.tag : "-"
  });

  const head = el("div", { className: "plugin-card__head" }, [
    el("div", { className: "plugin-card__identity" }, [
      iconTile,
      el("div", {}, [
        el("div", { className: "plugin-card__title-row" }, [
          el("h3", { className: "plugin-card__name", textContent: plugin.name })
        ]),
        el("div", {
          className: "plugin-card__host",
          textContent: `${plugin.hostApp} · ${plugin.hostCompat}`
        })
      ])
    ]),
    el("div", { className: "plugin-card__ver-col" }, [
      versionChip,
      el("span", {
        className: "plugin-card__date",
        textContent: release ? formatDate(release.publishedAt) : ""
      })
    ])
  ]);

  const chips = el(
    "ul",
    { className: "plugin-card__chips" },
    (plugin.highlights || []).map((h) => el("li", { className: "feature-chip", textContent: h }))
  );

  // If test channel is active and a newer CI-only test build exists without proxy token, show a crisp inline notice linking to test Actions.
  let ciBanner = null;
  if (
    state.channel === "test" &&
    plugin.testBuild &&
    !plugin.testBuild.proxyAvailable &&
    release &&
    release.sourceType !== "actions"
  ) {
    ciBanner = el("div", { className: "test-ci-banner" }, [
      el("span", {
        textContent: `test 分支已有更新构建 ${plugin.testBuild.tag}（Actions 产物）`
      }),
      el("a", {
        className: "test-ci-banner__link",
        href: plugin.testBuild.runUrl || plugin.actionsUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "前往获取"
      })
    ]);
  }

  let primaryBtn;
  if (primary) {
    const labelText =
      primary.kind === "dylib-arm64"
        ? "下载 arm64 .dylib"
        : primary.kind === "dylib-arm64e"
          ? "下载 arm64e .dylib"
          : primary.kind === "dylib"
            ? "下载注入版 .dylib"
            : `下载 ${primary.label}`;
    const dlIcon = el("span", { "aria-hidden": "true" });
    setSvg(dlIcon, DOWNLOAD_ICON);

    primaryBtn = el("a", { className: "btn btn--primary", href: primary.proxyUrl }, [
      dlIcon,
      el("span", { textContent: labelText }),
      primary.size ? el("span", { className: "btn__meta", textContent: formatBytes(primary.size) }) : null
    ]);
  } else {
    primaryBtn = el("a", {
      className: "btn btn--primary",
      href: plugin.testBranchUrl,
      target: "_blank",
      rel: "noopener noreferrer",
      textContent: "前往 test 分支"
    });
  }

  const sheetBtn = el("button", {
    className: "btn",
    type: "button",
    textContent: "全部安装包与日志",
    onClick: () => openDetailSheet(plugin.id)
  });

  const actions = el("div", { className: "plugin-card__actions" }, [primaryBtn, sheetBtn]);

  const panel = el("div", { className: "frame__panel" }, [
    head,
    el("p", { className: "plugin-card__summary", textContent: plugin.summary }),
    chips,
    ciBanner,
    actions
  ]);

  const footerMeta =
    release && release.sourceType === "actions"
      ? `来自 test 分支最新 CI 构建 · ${summarizePackageKinds(release)}`
      : summarizePackageKinds(release);

  const footer = el("div", { className: "frame__footer" }, [
    el("span", { textContent: footerMeta }),
    el("div", { className: "plugin-card__sublinks" }, [
      el("a", {
        className: "inline-link",
        href: plugin.testBranchUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "test 分支"
      }),
      el("a", {
        className: "inline-link",
        href: plugin.releasesUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "Releases"
      })
    ])
  ]);

  return el("article", { className: "frame", "data-plugin-id": plugin.id }, [panel, footer]);
}

function renderPluginGrid() {
  const grid = document.getElementById("plugin-grid");
  if (!grid || state.plugins.length === 0) return;
  grid.replaceChildren(...state.plugins.map((p) => renderPluginCard(p)));
}

/* ==========================================================================
   Safe Release Notes Renderer (Zero innerHTML XSS)
   ========================================================================== */
function appendFormattedInline(parent, text) {
  const parts = String(text || "").split(/(`[^`]+`)/g);
  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      parent.appendChild(el("code", { className: "inline-code", textContent: part.slice(1, -1) }));
    } else {
      parent.appendChild(document.createTextNode(part));
    }
  }
}

function renderReleaseNotes(bodyText) {
  const box = el("div", { className: "notes-box" });
  const raw = String(bodyText || "").trim();
  if (!raw) {
    box.appendChild(el("p", { textContent: "该版本暂无详细更新说明，可点击底部链接前往 GitHub 查看完整提交记录。" }));
    return box;
  }

  const lines = raw.split(/\r?\n/);
  let currentList = null;

  const flushList = () => {
    if (currentList) {
      box.appendChild(currentList);
      currentList = null;
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flushList();
      continue;
    }
    if (/^#{1,4}\s+/.test(trimmed)) {
      flushList();
      box.appendChild(el("h4", { textContent: trimmed.replace(/^#{1,4}\s+/, "") }));
    } else if (/^[-*•]\s+/.test(trimmed)) {
      if (!currentList) currentList = el("ul");
      const li = el("li");
      appendFormattedInline(li, trimmed.replace(/^[-*•]\s+/, ""));
      currentList.appendChild(li);
    } else {
      flushList();
      const p = el("p");
      appendFormattedInline(p, trimmed);
      box.appendChild(p);
    }
  }
  flushList();
  return box;
}

/* ==========================================================================
   Detail Sheet (Desktop Right Inset Sheet / Mobile iOS Bottom Sheet)
   ========================================================================== */
function getSheetSelectedRelease(plugin) {
  const chosenTag = state.selectedTagByPlugin[plugin.id];
  if (chosenTag && Array.isArray(plugin.releases)) {
    const found = plugin.releases.find((r) => r.tag === chosenTag);
    if (found) return found;
  }
  return getReleaseForChannel(plugin, state.channel);
}

async function copyDirectLink(path) {
  const fullUrl = new URL(path, window.location.origin).href;
  try {
    await navigator.clipboard.writeText(fullUrl);
    showToast("已复制直链下载地址");
  } catch {
    showToast("请长按或右键下载按钮复制链接");
  }
}

function renderDetailSheet() {
  const plugin = state.plugins.find((p) => p.id === state.activeSheetPluginId);
  if (!plugin) return;

  const release = getSheetSelectedRelease(plugin);
  const releases = Array.isArray(plugin.releases) && plugin.releases.length > 0 ? plugin.releases : release ? [release] : [];

  const iconEl = document.getElementById("sheet-icon");
  const titleEl = document.getElementById("sheet-title");
  const subtitleEl = document.getElementById("sheet-subtitle");
  const bodyEl = document.getElementById("sheet-body");
  const footerEl = document.getElementById("sheet-footer");

  if (iconEl) {
    iconEl.className = `app-tile app-tile--${plugin.accent}`;
    setSvg(iconEl, ICON_SVG[plugin.accent] || ICON_SVG.fanqiex);
  }
  if (titleEl) titleEl.textContent = plugin.name;
  if (subtitleEl) subtitleEl.textContent = `${plugin.hostApp} · ${plugin.hostCompat}`;

  // Version switcher section
  const select = el(
    "select",
    {
      className: "select-control",
      "aria-label": `选择 ${plugin.name} 版本`,
      onChange: (e) => {
        state.selectedTagByPlugin[plugin.id] = e.target.value;
        renderDetailSheet();
      }
    },
    releases.map((r) => {
      const badge = r.sourceType === "actions" ? "Test CI" : r.channel === "test" ? "Test" : "正式版";
      const opt = el("option", {
        value: r.tag,
        textContent: `${r.tag} · ${badge} · ${formatDate(r.publishedAt)}`
      });
      if (release && r.tag === release.tag) opt.selected = true;
      return opt;
    })
  );

  const versionSection = el("div", {}, [
    el("div", { className: "sheet-section__head" }, [
      el("span", { className: "sheet-section__label", textContent: "选择版本（含 test 与历史版本）" }),
      release
        ? el("span", {
            className: release.channel === "test" ? "version-chip version-chip--test" : "version-chip version-chip--stable",
            textContent: release.channel === "test" ? "Test 测试版" : "正式版"
          })
        : null
    ]),
    select
  ]);

  // Assets section
  const assetList = el(
    "div",
    { className: "asset-list" },
    ((release && release.assets) || []).map((asset, idx) => {
      const isPrimary = idx === 0 || asset.kind.startsWith("dylib");
      const copyBtn = el("button", {
        className: "icon-btn",
        type: "button",
        "aria-label": `复制 ${asset.name} 直链`,
        title: "复制直链",
        onClick: () => copyDirectLink(asset.proxyUrl)
      });
      setSvg(copyBtn, COPY_ICON);

      return el("div", { className: "asset-row" }, [
        el("div", { className: "asset-row__info" }, [
          el("div", { className: "asset-row__top" }, [
            el("span", {
              className: isPrimary ? "asset-badge asset-badge--primary" : "asset-badge",
              textContent: asset.label
            }),
            el("span", { className: "asset-row__name", textContent: asset.name })
          ]),
          el("span", {
            className: "asset-row__meta",
            textContent: `${asset.env}${asset.size ? ` · ${formatBytes(asset.size)}` : ""}`
          })
        ]),
        el("div", { className: "asset-row__actions" }, [
          copyBtn,
          el("a", {
            className: idx === 0 ? "btn btn--primary btn--sm" : "btn btn--sm",
            href: asset.proxyUrl,
            textContent: "下载"
          })
        ])
      ]);
    })
  );

  const assetsSection = el("div", {}, [
    el("div", { className: "sheet-section__head" }, [
      el("span", { className: "sheet-section__label", textContent: "可下载安装包（本站高速中转代理）" })
    ]),
    assetList
  ]);

  // Optional CI banner inside sheet if newer test CI build is not yet proxyable
  let sheetCiNotice = null;
  if (plugin.testBuild && !plugin.testBuild.proxyAvailable) {
    sheetCiNotice = el("div", { className: "test-ci-banner" }, [
      el("span", {
        textContent: `test 分支最新 CI 构建：${plugin.testBuild.name} (${formatDate(plugin.testBuild.publishedAt)})`
      }),
      el("a", {
        className: "test-ci-banner__link",
        href: plugin.testBuild.runUrl || plugin.actionsUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "打开 Actions"
      })
    ]);
  }

  // Notes section
  const notesSection = el("div", {}, [
    el("div", { className: "sheet-section__head" }, [
      el("span", { className: "sheet-section__label", textContent: "更新日志" }),
      release
        ? el("span", { className: "plugin-card__date", textContent: formatDate(release.publishedAt) })
        : null
    ]),
    renderReleaseNotes(release ? release.body : "")
  ]);

  if (bodyEl) {
    bodyEl.replaceChildren(versionSection, sheetCiNotice, assetsSection, notesSection);
    // Filter out nulls cleanly if sheetCiNotice is null
    if (!sheetCiNotice) {
      bodyEl.replaceChildren(versionSection, assetsSection, notesSection);
    }
  }

  if (footerEl) {
    footerEl.replaceChildren(
      el("div", { className: "plugin-card__sublinks" }, [
        el("a", {
          className: "inline-link",
          href: plugin.testBranchUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          textContent: "GitHub test 分支"
        }),
        release
          ? el("a", {
              className: "inline-link",
              href: release.htmlUrl,
              target: "_blank",
              rel: "noopener noreferrer",
              textContent: "当前 Release 页"
            })
          : null
      ]),
      el("a", {
        className: "inline-link",
        href: "https://t.me/naloiachat",
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: "反馈问题 @naloiachat"
      })
    );
  }
}

function openDetailSheet(pluginId) {
  if (state.plugins.length === 0) return;
  const plugin = state.plugins.find((p) => p.id === pluginId);
  if (!plugin) return;

  state.previousFocusEl = document.activeElement;
  state.activeSheetPluginId = pluginId;
  // Sync initial tag selection with current active channel
  const channelRel = getReleaseForChannel(plugin, state.channel);
  if (channelRel) {
    state.selectedTagByPlugin[pluginId] = channelRel.tag;
  }

  renderDetailSheet();

  const root = document.getElementById("detail-sheet-root");
  const sheet = document.getElementById("detail-sheet");
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  document.body.classList.add("overlay-locked");
  if (sheet) {
    requestAnimationFrame(() => sheet.focus());
  }
}

function closeDetailSheet() {
  const root = document.getElementById("detail-sheet-root");
  if (!root || root.getAttribute("data-open") !== "true") return;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  state.activeSheetPluginId = null;
  if (!state.cmdOpen) {
    document.body.classList.remove("overlay-locked");
  }
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

function initDetailSheet() {
  const closeBtn = document.getElementById("sheet-close-btn");
  const backdrop = document.getElementById("sheet-backdrop");
  if (closeBtn) closeBtn.addEventListener("click", closeDetailSheet);
  if (backdrop) backdrop.addEventListener("click", closeDetailSheet);

  // Delegate clicks for pre-rendered fallback buttons before live data arrives
  document.addEventListener("click", (e) => {
    const trigger = e.target.closest("[data-open-sheet]");
    if (!trigger) return;
    openDetailSheet(trigger.getAttribute("data-open-sheet"));
  });
}

/* ==========================================================================
   ⌘K Command Palette
   ========================================================================== */
function buildCommandItems(query) {
  const q = String(query || "").trim().toLowerCase();
  const items = [];

  for (const p of state.plugins) {
    const rel = getReleaseForChannel(p, state.channel);
    const primary = getPrimaryAsset(rel);
    const hay = `${p.name} ${p.hostApp} ${p.summary} ${rel ? rel.tag : ""}`.toLowerCase();
    if (!q || hay.includes(q)) {
      items.push({
        group: "插件详情与下载",
        title: `${p.name} · ${p.hostApp}`,
        sub: rel ? `${rel.tag}${primary ? ` · ${primary.name}` : ""}` : p.repo,
        action: () => {
          closeCommandPalette();
          openDetailSheet(p.id);
        }
      });
    }
  }

  const actions = [
    {
      group: "快捷操作",
      title: "切换到 Test 最新版通道",
      sub: "优先显示 GitHub test 分支最新构建",
      keywords: "test 测试 最新 通道",
      action: () => {
        setChannel("test");
        closeCommandPalette();
        showToast("已切换到 Test 最新版通道");
      }
    },
    {
      group: "快捷操作",
      title: "切换到正式版通道",
      sub: "仅展示 main 分支正式版 Releases",
      keywords: "stable 正式 稳定 通道",
      action: () => {
        setChannel("stable");
        closeCommandPalette();
        showToast("已切换到正式版通道");
      }
    },
    {
      group: "快捷操作",
      title: "切换浅色 / 深色外观",
      sub: "立即切换当前页面主题",
      keywords: "theme dark light 深色 浅色 主题 外观",
      action: () => {
        applyTheme(getCurrentTheme() === "dark" ? "light" : "dark", true);
        closeCommandPalette();
      }
    },
    {
      group: "社区与源码",
      title: "打开 Telegram 官方频道 @Naloiafeed",
      sub: "新版本与更新说明优先发布",
      keywords: "telegram channel 频道 naloiafeed",
      action: () => {
        closeCommandPalette();
        window.open("https://t.me/Naloiafeed", "_blank", "noopener,noreferrer");
      }
    },
    {
      group: "社区与源码",
      title: "加入 Telegram 交流群 @naloiachat",
      sub: "反馈问题与适配交流",
      keywords: "telegram group chat 交流群 naloiachat",
      action: () => {
        closeCommandPalette();
        window.open("https://t.me/naloiachat", "_blank", "noopener,noreferrer");
      }
    }
  ];

  for (const act of actions) {
    const hay = `${act.title} ${act.sub} ${act.keywords}`.toLowerCase();
    if (!q || hay.includes(q)) {
      items.push(act);
    }
  }

  return items;
}

function renderCommandList() {
  const list = document.getElementById("cmd-list");
  if (!list) return;
  const items = buildCommandItems(state.cmdQuery);
  if (state.cmdIndex >= items.length) state.cmdIndex = Math.max(0, items.length - 1);

  if (items.length === 0) {
    list.replaceChildren(el("div", { className: "cmd-empty", textContent: "未找到匹配的插件或命令" }));
    return;
  }

  const nodes = [];
  let lastGroup = null;
  items.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      nodes.push(el("div", { className: "cmd-group-label", textContent: item.group }));
      lastGroup = item.group;
    }
    nodes.push(
      el(
        "button",
        {
          className: "cmd-item",
          type: "button",
          role: "option",
          "aria-selected": idx === state.cmdIndex ? "true" : "false",
          onMouseEnter: () => {
            state.cmdIndex = idx;
            for (const opt of list.querySelectorAll(".cmd-item")) {
              opt.setAttribute("aria-selected", "false");
            }
            const target = list.querySelectorAll(".cmd-item")[idx];
            if (target) target.setAttribute("aria-selected", "true");
          },
          onClick: item.action
        },
        [
          el("div", { className: "cmd-item__left" }, [
            el("span", { textContent: item.title })
          ]),
          el("span", { className: "cmd-item__sub mono", textContent: item.sub })
        ]
      )
    );
  });

  list.replaceChildren(...nodes);
}

function openCommandPalette() {
  if (state.activeSheetPluginId) closeDetailSheet();
  state.previousFocusEl = document.activeElement;
  state.cmdOpen = true;
  state.cmdQuery = "";
  state.cmdIndex = 0;

  const root = document.getElementById("cmd-root");
  const input = document.getElementById("cmd-input");
  if (input) input.value = "";
  renderCommandList();

  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  document.body.classList.add("overlay-locked");
  if (input) {
    requestAnimationFrame(() => input.focus());
  }
}

function closeCommandPalette() {
  const root = document.getElementById("cmd-root");
  if (!root || !state.cmdOpen) return;
  state.cmdOpen = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  if (!state.activeSheetPluginId) {
    document.body.classList.remove("overlay-locked");
  }
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

function initCommandPalette() {
  const openBtn = document.getElementById("cmd-open-btn");
  const backdrop = document.getElementById("cmd-backdrop");
  const input = document.getElementById("cmd-input");

  if (openBtn) openBtn.addEventListener("click", openCommandPalette);
  if (backdrop) backdrop.addEventListener("click", closeCommandPalette);

  if (input) {
    input.addEventListener("input", (e) => {
      state.cmdQuery = e.target.value;
      state.cmdIndex = 0;
      renderCommandList();
    });

    input.addEventListener("keydown", (e) => {
      const items = buildCommandItems(state.cmdQuery);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        state.cmdIndex = (state.cmdIndex + 1) % Math.max(1, items.length);
        renderCommandList();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.cmdIndex = (state.cmdIndex - 1 + Math.max(1, items.length)) % Math.max(1, items.length);
        renderCommandList();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (items[state.cmdIndex]) items[state.cmdIndex].action();
      }
    });
  }

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (state.cmdOpen) closeCommandPalette();
      else openCommandPalette();
      return;
    }
    if (e.key === "Escape") {
      if (state.cmdOpen) {
        e.preventDefault();
        closeCommandPalette();
      } else if (state.activeSheetPluginId) {
        e.preventDefault();
        closeDetailSheet();
      }
    }
  });
}

/* ==========================================================================
   Live Sync from Cloudflare Worker (/api/releases)
   ========================================================================== */
async function syncReleases(forceRefresh = false) {
  const refreshBtn = document.getElementById("refresh-btn");
  const syncPill = document.getElementById("hero-sync-pill");
  const footerMeta = document.getElementById("footer-sync-meta");

  if (refreshBtn) {
    refreshBtn.disabled = true;
    const label = refreshBtn.querySelector("span");
    if (label) label.textContent = "同步中…";
  }

  try {
    const res = await fetch(forceRefresh ? "/api/releases?refresh=1" : "/api/releases", {
      headers: { accept: "application/json" }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.plugins) || data.plugins.length === 0) {
      throw new Error("Empty payload");
    }

    state.plugins = data.plugins;
    renderPluginGrid();
    if (state.activeSheetPluginId) renderDetailSheet();

    const liveCount = data.plugins.filter((p) => p.source === "github").length;
    const syncDate = formatDate(data.syncedAt);

    if (syncPill) {
      syncPill.replaceChildren(
        el("strong", { textContent: "Test 通道优先" }),
        el("span", {
          textContent: liveCount > 0 ? `已实时同步 ${liveCount}/${data.plugins.length} 仓库 (${syncDate})` : "当前展示内置最新快照"
        })
      );
    }

    if (footerMeta) {
      footerMeta.textContent =
        liveCount > 0
          ? `已从 GitHub 同步 ${liveCount}/${data.plugins.length} 个仓库的最新 test 与 Releases · ${syncDate}`
          : "当前使用内置快照，所有直链下载仍由 Cloudflare Workers 中转代理";
    }

    if (forceRefresh) {
      showToast("已刷新最新版本信息");
    }
  } catch {
    if (forceRefresh) {
      showToast("刷新失败，已保留当前快照");
    }
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      const label = refreshBtn.querySelector("span");
      if (label) label.textContent = "刷新同步";
    }
  }
}

initThemeToggle();
initSegmentedControl();
initDetailSheet();
initCommandPalette();

const refreshBtn = document.getElementById("refresh-btn");
if (refreshBtn) {
  refreshBtn.addEventListener("click", () => syncReleases(true));
}

syncReleases(false);
