import { logRequirement } from "./diagnostic-status.js";
import { feedbackTime, localDeadline, loadFeedback } from "./feedback-view.js";
import {
  ATTACHMENT_RETENTION_DAYS, ATTACHMENT_RETENTION_MS, ATTACHMENTS_EXPIRED_MESSAGE, FEEDBACK_STATUS_LABELS
} from "./feedback-status.js";
import { repairCenter } from "./repair-center.js?v=20261230local";
import { initRewardDialogs, showFeedbackSuccess } from "./reward.js";
import { normalizeVideoInput, mediaExtension, readBytes } from "./video-helpers.js?v=20261230speed";
import { MAX_BROWSER_BYTES, resolveBrowserHls, downloadBrowserHls, downloadWorkerBatches } from "./video-native.js?v=20261230speed";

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
  toastTimer: null,
  // Feedback & Developer Review state
  isAdmin: false,
  user: null,
  myStats: { total: 0, unread: 0 },
  feedbackConfigured: true,
  feedbackStorage: { db: true, r2: true, admin: true },
  feedbackItems: [],
  feedbackPage: 1,
  feedbackHasMore: false,
  feedbackTypeFilter: "all",
  feedbackPluginFilter: "all",
  feedbackStatusFilter: "all",
  feedbackScope: "all",
  submitOpen: false,
  feedbackBoardOpen: false,
  submitType: "bug",
  pendingAttachments: [],
  uploadingCount: 0,
  uploadError: "",
  activeFeedbackId: null,
  adminLoginOpen: false,
  userAuthOpen: false,
  userAuthMode: "login"
};

const TRACKING_CODES_STORAGE_KEY = "naloia_my_tracking_codes";

function getSavedTrackingCodes() {
  try {
    const raw = localStorage.getItem(TRACKING_CODES_STORAGE_KEY);
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.filter((c) => typeof c === "string") : [];
  } catch {
    return [];
  }
}

function saveTrackingCode(code) {
  if (!code) return;
  try {
    const list = getSavedTrackingCodes().filter((c) => c !== code);
    list.unshift(code);
    localStorage.setItem(TRACKING_CODES_STORAGE_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {}
}

function clearSavedTrackingCodes() {
  try {
    localStorage.removeItem(TRACKING_CODES_STORAGE_KEY);
  } catch {}
}

const PLUGIN_LABELS = {
  fanqiex: "FanqieX",
  honggo: "Honggo",
  dye: "Dye",
  wechatstyle: "WeChatStyle",
  general: "官网 / 其他"
};

const STATUS_META = Object.fromEntries(Object.entries(FEEDBACK_STATUS_LABELS)
  .map(([value, label]) => [value, { label, cls: `fb-status--${value}` }]));

const LOCAL_REPAIR_LABELS = {
  local_work: "本地修复中", local_ci: "测试版构建中", local_failed: "测试版构建未通过", local_ready: "测试版已出，待真机验收"
};
function feedbackLabel(item) {
  if (item.logReview) return "日志待人工核实";
  const last = item.history?.at(-1);
  return LOCAL_REPAIR_LABELS[last?.localState] || STATUS_META[item.status]?.label || STATUS_META.pending.label;
}

const PRIORITY_LABELS = { normal: "普通", low: "低", high: "高", urgent: "紧急" };
const STATUS_FILTER = document.getElementById("feedback-status-filter");
STATUS_FILTER.replaceChildren(...Object.entries({
  all: { label: "全部状态" }, ...STATUS_META
}).map(([value, meta]) => el("option", { value, textContent: meta.label })));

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
function hasAnyOpenOverlay() {
  return Boolean(
    state.activeSheetPluginId ||
      state.cmdOpen ||
      state.feedbackBoardOpen ||
      state.submitOpen ||
      state.activeFeedbackId ||
      state.adminLoginOpen ||
      state.userAuthOpen
  );
}

function syncBodyOverlayLock() {
  document.body.classList.toggle("overlay-locked", hasAnyOpenOverlay());
}

function updateGenericSegmentIndicator(containerId, indicatorId) {
  const seg = document.getElementById(containerId);
  const indicator = document.getElementById(indicatorId);
  if (!seg || !indicator) return;
  const activeBtn = seg.querySelector('.segmented__btn[aria-pressed="true"]');
  if (!activeBtn) return;
  indicator.style.width = `${activeBtn.offsetWidth}px`;
  indicator.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
}

function updateSegmentIndicator() {
  updateGenericSegmentIndicator("channel-segmented", "channel-indicator");
  updateGenericSegmentIndicator("feedback-type-segmented", "feedback-type-indicator");
  updateGenericSegmentIndicator("fb-form-type-seg", "fb-form-type-indicator");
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
    ...(state.isAdmin ? [{
      group: "开发者工具",
      title: "视频解析与下载",
      sub: "解析网页或视频链接",
      keywords: "video download 视频 解析 下载",
      action: () => {
        closeCommandPalette();
        openFeedbackBoard();
        const details = document.getElementById("developer-video-details");
        details.open = true;
        document.getElementById("developer-video-url").focus();
      }
    }] : []),
    {
      group: "反馈与需求",
      title: state.isAdmin ? "打开开发者反馈工作台" : "打开反馈与功能需求看板",
      sub: "查看反馈和处理进度",
      keywords: "board 看板 反馈 需求 后台",
      action: () => {
        closeCommandPalette();
        openFeedbackBoard();
      }
    },
    ...(!state.isAdmin ? [
      {
        group: "反馈与需求",
        title: state.user ? `我的反馈进度（@${state.user.username}）` : "用户登录 / 注册（追踪反馈进度）",
        sub: state.user ? `共 ${state.myStats.total} 条提交，${state.myStats.unread} 条新更新` : "登录后可查看 Bug 修复与需求采纳进展",
        keywords: "user login account 我的 反馈 进度 通知 登录 注册",
        action: () => {
          closeCommandPalette();
          if (state.user) openFeedbackBoard();
          else openUserAuth("login");
        }
      },
      {
        group: "反馈与需求",
        title: "提交 Bug 反馈（必传诊断日志）",
        sub: "打开反馈提交抽屉",
        keywords: "bug 反馈 报错 问题 上传 截图 视频 日志",
        action: () => {
          closeCommandPalette();
          openFeedbackSubmit("bug");
        }
      },
      {
        group: "反馈与需求",
        title: "提交新功能需求",
        sub: "提交给开发者审核排期",
        keywords: "feature 需求 建议 新功能",
        action: () => {
          closeCommandPalette();
          openFeedbackSubmit("feature");
        }
      },
    ] : []),
    {
      group: "反馈与需求",
      title: state.isAdmin ? "退出开发者模式" : "开发者登录（审核反馈）",
      sub: state.isAdmin ? "当前已登录开发者身份" : "输入 ADMIN_PASSWORD 解锁审核",
      keywords: "admin dev 开发者 登录 审核",
      action: () => {
        closeCommandPalette();
        if (state.isAdmin) logoutAdmin();
        else openAdminLogin();
      }
    },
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
      if (document.querySelector(".site-dialog[open]")) return;
      if (state.cmdOpen) {
        e.preventDefault();
        closeCommandPalette();
      } else if (state.adminLoginOpen) {
        e.preventDefault();
        closeAdminLogin();
      } else if (state.userAuthOpen) {
        e.preventDefault();
        closeUserAuth();
      } else if (state.submitOpen) {
        e.preventDefault();
        closeFeedbackSubmit();
      } else if (state.activeFeedbackId) {
        e.preventDefault();
        closeFeedbackDetail();
      } else if (state.feedbackBoardOpen) {
        e.preventDefault();
        closeFeedbackBoard();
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

/* ==========================================================================
   Feedback Board, Uploads & Developer Review
   ========================================================================== */
function openFeedbackBoard(scope = "all") {
  state.feedbackScope = scope;
  if (!state.feedbackBoardOpen) {
    state.previousFocusEl = document.activeElement;
    document.querySelector(".board-modal__body").scrollTop = 0;
  }
  state.feedbackBoardOpen = true;
  const root = document.getElementById("feedback-board-root");
  const dialog = document.getElementById("fb-board-dialog");
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  syncBodyOverlayLock();
  updateAdminButtonUI();
  updateUserAccountUI();
  const loading = fetchFeedbackList();
  requestAnimationFrame(() => {
    updateGenericSegmentIndicator("feedback-type-segmented", "feedback-type-indicator");
    if (!state.activeFeedbackId) dialog?.focus();
  });
  return loading;
}

function closeFeedbackBoard() {
  const root = document.getElementById("feedback-board-root");
  if (!root || !state.feedbackBoardOpen) return;
  state.feedbackBoardOpen = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  syncBodyOverlayLock();
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

function updateFeedbackEntryBadges() {
  const count = state.isAdmin ? 0 : state.myStats.total;
  const navBadge = document.getElementById("nav-feedback-badge");
  if (navBadge) {
    navBadge.textContent = String(count);
    navBadge.hidden = count === 0;
  }
  const heroCount = document.getElementById("hero-board-count");
  if (heroCount) {
    heroCount.textContent = count > 0 ? String(count) : "";
  }
}

function updateUserAccountUI() {
  const user = state.user;
  const unread = (state.myStats && state.myStats.unread) || 0;
  const total = (state.myStats && state.myStats.total) || 0;

  const topbarLabel = document.getElementById("topbar-user-label");
  const topbarUnread = document.getElementById("topbar-unread-badge");
  if (topbarLabel) {
    topbarLabel.textContent = user ? `@${user.displayName || user.username}` : "账号登录";
  }
  if (topbarUnread) {
    topbarUnread.textContent = unread > 99 ? "99+" : String(unread);
    topbarUnread.hidden = !(user && unread > 0);
  }

  const heroMyLabel = document.getElementById("hero-my-btn-label");
  const heroMyUnread = document.getElementById("hero-my-unread-badge");
  if (heroMyLabel) {
    heroMyLabel.textContent = user ? `我的进度 (${total})` : "我的进度";
  }
  if (heroMyUnread) {
    heroMyUnread.textContent = unread > 99 ? "99+" : String(unread);
    heroMyUnread.hidden = !(user && unread > 0);
  }

  const boardUserBtn = document.getElementById("board-user-auth-btn");
  if (boardUserBtn) {
    boardUserBtn.textContent = user ? `@${user.displayName || user.username} · 退出` : "用户登录";
  }

  const updateBanner = document.getElementById("user-update-banner");
  const updateBannerTitle = document.getElementById("user-update-banner-title");
  if (updateBanner) {
    updateBanner.hidden = state.isAdmin || !(user && unread > 0);
  }
  if (updateBannerTitle && unread > 0) {
    updateBannerTitle.textContent = `你有 ${unread} 条反馈/需求有新进展`;
  }

  const claimBtn = document.getElementById("feedback-claim-btn");
  if (claimBtn) {
    claimBtn.hidden = !user;
  }
}

function updateAdminButtonUI() {
  const { isAdmin } = state;
  const repairPanel = document.getElementById("repair-panel");
  repairPanel.hidden = !isAdmin;
  if (!isAdmin) {
    repairPanel.querySelector("details").open=false;
    document.getElementById("repair-center").replaceChildren();
  }
  updateVideoToolUI(isAdmin);
  document.getElementById("feedback-board-root").dataset.admin = String(isAdmin);
  const btn = document.getElementById("admin-auth-btn");
  btn.textContent = isAdmin ? "退出开发者" : "开发者登录";
  document.getElementById("feedback-heading").textContent = isAdmin ? "反馈工作台" : "反馈与需求";
  document.getElementById("hero-board-btn-label").textContent = isAdmin ? "打开反馈工作台" : "查看反馈看板";
  const scope = document.getElementById("feedback-scope-filter");
  scope.hidden = isAdmin || !state.user;
  scope.value = state.feedbackScope;
  document.getElementById("feedback-cleanup-btn").hidden = !isAdmin;
  document.getElementById("feedback-order-desc").hidden = !isAdmin;
  document.getElementById("nav-feedback-label").textContent = isAdmin ? "反馈工作台" : "反馈与需求";
  document.getElementById("hero-feedback-desc").textContent = isAdmin
    ? "查看 Bug 和功能需求，更新处理状态与公开回复"
    : "免登录提交 Bug · 登录后追踪修复与采纳进度";
  for (const id of [
    "open-bug-btn", "open-feature-btn", "board-user-auth-btn", "feedback-board-desc",
    "feedback-track-form", "hero-feedback-submit-actions",
    "hero-my-feedback-btn", "topbar-user-btn"
  ]) {
    document.getElementById(id).hidden = isAdmin;
  }
}

function feedbackPager() {
  const { feedbackPage: page, feedbackHasMore } = state;
  return el("nav", { className: "feedback-pager", "aria-label": "反馈分页" }, [
    el("button", {
      type: "button", className: "btn btn--sm", textContent: "上一页",
      disabled: page === 1 ? "" : null, onClick: () => fetchFeedbackList(page - 1)
    }),
    el("span", { textContent: `第 ${page} 页` }),
    el("button", {
      type: "button", className: "btn btn--sm", textContent: "下一页",
      disabled: feedbackHasMore ? null : "", onClick: () => fetchFeedbackList(page + 1)
    })
  ]);
}

function renderFeedbackGrid() {
  const grid = document.getElementById("feedback-grid");
  if (!grid) return;

  if (!state.feedbackConfigured) {
    grid.replaceChildren(
      el("div", { className: "feedback-empty" }, [
        el("strong", { textContent: "反馈看板等待初始化存储绑定" }),
        el("span", {
          textContent: "请先在 Cloudflare Workers 的「设置 → 绑定」中挂载 D1 数据库（变量名 DB）和 R2 存储桶（变量名 FEEDBACK_BUCKET），刷新即可启用提交与附件上传。"
        })
      ])
    );
    return;
  }

  const items = state.isAdmin ? state.feedbackItems
    : state.feedbackItems.filter(item => item.publicOnly || (state.user && item.isMine));
  if (!state.isAdmin && !state.user && items.length === 0) {
    grid.replaceChildren(
      el("div", { className: "feedback-empty" }, [
        el("strong", { textContent: "当前筛选下没有公开的已完成反馈" }),
        el("span", {
          textContent: "提交 Bug 须附诊断日志。匿名提交后可用回执码绑定账号、补充材料并接收站内更新。"
        }),
        el("div", { className: "section__actions" }, [
          el("button", {
            className: "btn btn--primary btn--sm",
            type: "button",
            textContent: "登录 / 注册账号",
            onClick: () => openUserAuth("login")
          }),
          el("button", {
            className: "btn btn--sm",
            type: "button",
            textContent: "免登录提交 Bug",
            onClick: () => openFeedbackSubmit("bug")
          })
        ])
      ])
    );
    return;
  }

  if (items.length === 0 && state.isAdmin) {
    grid.replaceChildren(el("div", { className: "feedback-empty", textContent: "当前筛选下没有反馈。" }));
    return;
  }
  if (items.length === 0) {
    grid.replaceChildren(
      el("div", { className: "feedback-empty" }, [
        el("span", {
          textContent:
            "没有符合筛选条件的反馈。匿名提交可用回执码绑定。"
        }),
        el("div", { className: "section__actions" }, [
          el("button", {
            className: "btn btn--primary btn--sm",
            type: "button",
            textContent: "提交第一条 Bug",
            onClick: () => openFeedbackSubmit("bug")
          }),
          el("button", {
            className: "btn btn--sm",
            type: "button",
            textContent: "提交功能需求",
            onClick: () => openFeedbackSubmit("feature")
          })
        ])
      ])
    );
    return;
  }

  grid.replaceChildren(
    ...items.map((item) => {
      const statusMeta = STATUS_META[item.status] || STATUS_META.pending;
      const pluginLabel = PLUGIN_LABELS[item.pluginId] || item.pluginId;
      const isBug = item.type === "bug";

      const badgeChildren = [
        el("span", {
          className: isBug ? "fb-badge fb-badge--bug" : "fb-badge fb-badge--feature",
          textContent: isBug ? "Bug" : "功能需求"
        }),
        el("span", { className: "fb-badge fb-badge--plugin", textContent: pluginLabel }),
        el("span", { className: `fb-badge ${statusMeta.cls}`, textContent: feedbackLabel(item) })
      ];
      const ageLabel = state.isAdmin && item.openDays >= 3 ? `已提交 ${item.openDays} 天` : "";
      if (ageLabel) {
        badgeChildren.push(el("span", {
          className: "fb-badge fb-badge--age", textContent: ageLabel
        }));
      }
      if (!state.isAdmin && item.isMine) {
        badgeChildren.push(el("span", { className: "fb-badge fb-badge--mine", textContent: "我的" }));
      }
      if (!state.isAdmin && item.hasUpdate) {
        badgeChildren.push(el("span", { className: "fb-badge fb-badge--update", textContent: "状态已更新" }));
      }

      const head = el("div", { className: "feedback-card__head" }, [
        el("div", { className: "feedback-card__badges" }, badgeChildren),
        el("span", { className: "plugin-card__date", textContent: formatDate(item.createdAt) })
      ]);

      const metaParts = [];
      if (item.pluginVersion) metaParts.push(item.pluginVersion);
      if (item.deviceEnv) metaParts.push(item.deviceEnv);
      const metaRow =
        metaParts.length > 0
          ? el("div", { className: "feedback-card__meta", textContent: metaParts.join(" · ") })
          : null;

      let thumbsRow = null;
      if (!state.isAdmin && Array.isArray(item.attachments) && item.attachments.length > 0) {
        const thumbNodes = [];
        for (const att of item.attachments.slice(0, 4)) {
          if (att.kind === "image") {
            thumbNodes.push(
              el("img", {
                className: "thumb-img",
                src: att.url,
                alt: att.name,
                loading: "lazy"
              })
            );
          } else if (att.kind === "video") {
            thumbNodes.push(
              el("span", { className: "thumb-chip", textContent: `视频 · ${att.name}` })
            );
          } else {
            thumbNodes.push(
              el("span", { className: "thumb-chip", textContent: `文件 · ${att.name}` })
            );
          }
        }
        if (item.attachments.length > 4) {
          thumbNodes.push(
            el("span", { className: "thumb-chip", textContent: `+${item.attachments.length - 4}` })
          );
        }
        thumbsRow = el("div", { className: "feedback-card__thumbs" }, thumbNodes);
      }

      const replyBox = !state.isAdmin && item.devNote
        ? el("div", { className: "dev-reply-box" }, [
            el("span", { className: "dev-reply-box__label", textContent: "开发者回复" }),
            el("span", { textContent: item.devNote })
          ])
        : null;

      const panel = el("div", { className: "frame__panel" }, [
        head,
        el("h3", { className: "feedback-card__title", textContent: item.title }),
        item.publicOnly ? null : el("p", { className: "feedback-card__desc", textContent: item.description }),
        el("div", { className: "feedback-card__meta", textContent: [
          `#${item.id.slice(-8)}`,
          item.devUpdatedAt ? `处理于 ${feedbackTime(item.devUpdatedAt)}` : "",
          item.priority && item.priority !== "normal" ? `${PRIORITY_LABELS[item.priority]}优先级` : "",
          item.attachments?.some(att => att.addedAt && att.addedAt > (item.devUpdatedAt || "")) ? "有补传附件" : ""
        ].filter(Boolean).join(" · ") }),
        state.isAdmin ? null : metaRow,
        thumbsRow,
        replyBox
      ]);

      const footer = el("div", { className: "frame__footer" }, [
        el("span", {
          textContent: [
            item.publicOnly ? "公开进展" : item.authorName || "匿名用户",
            item.attachmentsExpired ? ATTACHMENTS_EXPIRED_MESSAGE
              : item.attachments?.length ? `${item.attachments.length} 个附件` : ""
          ]
            .filter(Boolean)
            .join(" · ")
        }),
        el("span", {
          className: "inline-link",
          textContent: state.isAdmin ? "审核与回复" : item.hasUpdate ? "查看新进度" : "查看详情"
        })
      ]);

      return el(
        "article",
        {
          className: !state.isAdmin && item.hasUpdate ? "frame feedback-card feedback-card--unread" : "frame feedback-card",
          tabindex: "0",
          role: "button",
          "aria-label": `查看${isBug ? "Bug" : "需求"}：${item.title}${ageLabel ? `，${ageLabel}` : ""}`,
          onClick: () => openFeedbackDetail(item.id),
          onKeydown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openFeedbackDetail(item.id);
            }
          }
        },
        [panel, footer]
      );
    })
  );
  if (state.isAdmin && (state.feedbackPage > 1 || state.feedbackHasMore)) {
    grid.prepend(feedbackPager());
    grid.append(feedbackPager());
  }
}

function showFeedbackError(message, page) {
  const grid = document.getElementById("feedback-grid");
  grid?.replaceChildren(el("div", { className: "feedback-empty", role: "alert" }, [
    el("span", { textContent: message }),
    el("button", {
      className: "btn btn--sm", type: "button", textContent: "重新加载",
      onClick: () => fetchFeedbackList(page)
    })
  ]));
}

let feedbackRequestId = 0;

async function fetchFeedbackList(page = 1) {
  const requestId = ++feedbackRequestId;
  let data;
  try {
    const params = new URLSearchParams();
    if (state.isAdmin && page > 1) params.set("page", page);
    if (state.feedbackScope === "mine" && state.user && !state.isAdmin) params.set("scope", "mine");
    if (state.feedbackTypeFilter !== "all") params.set("type", state.feedbackTypeFilter);
    if (state.feedbackPluginFilter !== "all") params.set("plugin", state.feedbackPluginFilter);
    if (state.feedbackStatusFilter !== "all") params.set("status", state.feedbackStatusFilter);

    const qs = params.toString();
    data = await loadFeedback(qs ? `/api/feedback?${qs}` : "/api/feedback");
  } catch (error) {
    if (requestId === feedbackRequestId) showFeedbackError(error.message, page);
    return false;
  }

  if (requestId !== feedbackRequestId) return false;
  try {
    // A review or deletion may remove the last match on the current page.
    if (data.isAdmin && data.page > 1 && !data.items.length) return fetchFeedbackList(data.page - 1);
    if ((data.page || 1) !== state.feedbackPage) document.querySelector(".board-modal__body").scrollTop = 0;
    state.feedbackPage = data.page || 1;
    state.feedbackHasMore = Boolean(data.hasMore);
    state.feedbackConfigured = Boolean(data.configured);
    state.feedbackStorage = data.storage || { db: false, r2: false, admin: false };
    state.isAdmin = Boolean(data.isAdmin);
    state.user = data.user || null;
    state.myStats = data.myStats || { total: 0, unread: 0 };
    state.feedbackItems = Array.isArray(data.items) ? data.items : [];
    renderFeedbackGrid();
  } catch (error) {
    console.error("Feedback rendering failed", error);
    showFeedbackError("反馈已收到，但列表显示失败", page);
    return false;
  }

  // A detail view or repair link must never replace a successfully rendered list.
  try {
    updateAdminButtonUI();
    updateUserAccountUI();
    updateFeedbackEntryBadges();
    if (state.activeFeedbackId) {
      const stillExists = state.feedbackItems.some((i) => i.id === state.activeFeedbackId);
      if (stillExists) renderFeedbackDetail();
      else closeFeedbackDetail();
    }
    const requested=new URLSearchParams(location.search).get("repair");
    if (requested && /^(bug|simulation)_[a-z0-9_]+$/.test(requested) && state.isAdmin) {
      history.replaceState(null,"",location.pathname);
      if (!state.feedbackBoardOpen) openFeedbackBoard();
      await openRepairTicket(requested);
    }
  } catch (error) {
    console.error("Feedback panel update failed", error);
    showToast("反馈已加载，部分面板显示失败");
  }
  return requestId === feedbackRequestId;
}

/* --- Submission Sheet --- */
function setSubmitType(type) {
  state.submitType = type === "feature" ? "feature" : "bug";
  const isBug = state.submitType === "bug";

  const seg = document.getElementById("fb-form-type-seg");
  if (seg) {
    for (const btn of seg.querySelectorAll("button[data-submit-type]")) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-submit-type") === state.submitType ? "true" : "false");
    }
  }
  requestAnimationFrame(() => updateGenericSegmentIndicator("fb-form-type-seg", "fb-form-type-indicator"));

  const titleHeading = document.getElementById("fb-submit-title");
  const titleLabel = document.getElementById("fb-title-label");
  const titleInput = document.getElementById("fb-title");
  const descLabel = document.getElementById("fb-desc-label");
  const descInput = document.getElementById("fb-desc");
  const envField = document.getElementById("fb-env-field");
  const verField = document.getElementById("fb-version-field");

  if (titleHeading) titleHeading.textContent = isBug ? "提交 Bug 反馈" : "提交功能需求";
  if (titleLabel) titleLabel.textContent = isBug ? "问题标题 *" : "需求标题 *";
  if (titleInput) titleInput.placeholder = isBug ? "一句话概括遇到的 Bug" : "一句话概括希望新增或优化的功能";
  if (descLabel) descLabel.textContent = isBug ? "复现步骤与详细描述 *" : "使用场景与期望效果 *";
  if (descInput) {
    descInput.placeholder = isBug
      ? "例：打开阅读页，开启夜间模式后翻页。预期保持深色，实际闪白。14:30 左右，5 次中出现 2 次。"
      : "请描述你希望解决什么场景，以及期望的交互效果…";
  }
  document.getElementById("fb-submit-subtitle").textContent = isBug
    ? "免登录 · 缺少诊断日志将直接驳回" : "免登录 · 功能建议无需日志";
  document.getElementById("fb-bug-guide").hidden = !isBug;
  document.getElementById("fb-log-guide").hidden = !isBug;
  document.getElementById("fb-upload-label").textContent = isBug ? "诊断日志（必传）" : "附件（选填）";
  updateLogStatus();
  if (envField) envField.hidden = !isBug;
  if (verField) verField.hidden = !isBug;
}

function updateLogStatus() {
  const status = document.getElementById("fb-log-status");
  const result = logRequirement(state.pendingAttachments);
  status.hidden = state.submitType !== "bug";
  status.textContent = state.uploadingCount ? "正在上传并检查附件…" :
    state.uploadError ? [state.uploadError, result.accepted ? result.message : ""].join(" ") : result.message;
  return result.accepted && !state.uploadingCount;
}

function renderPendingUploads() {
  updateLogStatus();
  const list = document.getElementById("fb-upload-list");
  if (!list) return;
  if (state.pendingAttachments.length === 0 && state.uploadingCount === 0) {
    list.replaceChildren();
    return;
  }

  const nodes = state.pendingAttachments.map((att, idx) => {
    const leftChildren = [];
    if (att.kind === "image") {
      leftChildren.push(el("img", { className: "upload-item__thumb", src: att.url, alt: att.name }));
    }
    leftChildren.push(
      el("div", { style: "min-width:0" }, [
        el("div", { className: "upload-item__name", textContent: att.name }),
        el("div", {
          className: "upload-item__meta",
          textContent: `${att.kind === "image" ? "截图" : att.kind === "video" ? "视频" : att.diagnostic ? "诊断日志" : att.diagnosticStatus === "review" ? "待核实日志" : "文件"} · ${formatBytes(att.size)}`
        })
      ])
    );

    return el("div", { className: "upload-item" }, [
      el("div", { className: "upload-item__left" }, leftChildren),
      el("button", {
        className: "icon-btn icon-btn--ghost",
        type: "button",
        "aria-label": `移除 ${att.name}`,
        textContent: "×",
        onClick: () => {
          state.pendingAttachments.splice(idx, 1);
          state.uploadError = "";
          renderPendingUploads();
        }
      })
    ]);
  });

  if (state.uploadingCount > 0) {
    nodes.push(
      el("div", { className: "upload-item" }, [
        el("span", { textContent: `正在上传 ${state.uploadingCount} 个附件…` })
      ])
    );
  }

  list.replaceChildren(...nodes);
}

async function uploadFeedbackFile(file) {
  if (!file.size) throw new Error("文件为空，请重新导出后上传");
  if (file.size > 25 * 1024 * 1024) throw new Error(`${file.name} 超过 25 MB 限制`);
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch("/api/feedback/upload", { method: "POST", body: fd }).catch(() => null);
  if (!res) throw new Error("上传中断，请检查网络后重试。");
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.attachment?.uploadToken || !data.attachment.key) {
    throw new Error(data?.error || `未能确认上传结果（${res.status}），请重新上传。`);
  }
  return data.attachment;
}

async function handleSelectedFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const remaining = 6 - state.pendingAttachments.length - state.uploadingCount;
  state.uploadError = files.length > remaining ? "最多 6 个附件，超出的文件未上传。请移除多余附件后重试。" : "";
  if (state.uploadError) showToast(state.uploadError);
  const batch = files.slice(0, Math.max(0, remaining));
  state.uploadingCount += batch.length;
  updateLogStatus();
  for (const file of batch) {
    renderPendingUploads();

    try {
      state.pendingAttachments.push(await uploadFeedbackFile(file));
    } catch (err) {
      state.uploadError = err.message || "附件上传失败，请重试。";
      showToast(state.uploadError);
    } finally {
      state.uploadingCount = Math.max(0, state.uploadingCount - 1);
      renderPendingUploads();
    }
  }
}

function openFeedbackSubmit(type = "bug") {
  if (state.isAdmin) return;
  state.previousFocusEl = document.activeElement;
  state.submitOpen = true;
  setSubmitType(type);
  renderPendingUploads();

  const root = document.getElementById("feedback-submit-root");
  const sheet = document.getElementById("fb-submit-sheet");
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  syncBodyOverlayLock();
  if (sheet) {
    requestAnimationFrame(() => {
      updateGenericSegmentIndicator("fb-form-type-seg", "fb-form-type-indicator");
      sheet.focus();
      document.getElementById("fb-submit-form").scrollTop = 0;
    });
  }
}

function closeFeedbackSubmit() {
  const root = document.getElementById("feedback-submit-root");
  if (!root || !state.submitOpen) return;
  state.submitOpen = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  syncBodyOverlayLock();
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

/* --- Feedback Detail & Developer Review Sheet --- */
function renderFeedbackDetail() {
  const item = state.feedbackItems.find((i) => i.id === state.activeFeedbackId);
  if (!item) return;

  const statusMeta = STATUS_META[item.status] || STATUS_META.pending;
  const pluginLabel = PLUGIN_LABELS[item.pluginId] || item.pluginId;
  const isBug = item.type === "bug";

  const titleEl = document.getElementById("fb-detail-title");
  const subEl = document.getElementById("fb-detail-subtitle");
  const bodyEl = document.getElementById("fb-detail-body");
  const footerEl = document.getElementById("fb-detail-footer");

  if (titleEl) titleEl.textContent = item.title;
  if (subEl) {
    const parts = [isBug ? "Bug 反馈" : "功能需求", pluginLabel, `#${item.id.slice(-8)}`, `提交于 ${feedbackTime(item.createdAt)}`];
    if (item.pluginVersion) parts.push(item.pluginVersion);
    subEl.textContent = parts.join(" · ");
  }

  const sections = [];

  // Status & Environment metadata row
  const badgeRow = el("div", { className: "feedback-card__badges" }, [
    el("span", {
      className: isBug ? "fb-badge fb-badge--bug" : "fb-badge fb-badge--feature",
      textContent: isBug ? "Bug" : "功能需求"
    }),
    el("span", { className: "fb-badge fb-badge--plugin", textContent: pluginLabel }),
    el("span", { className: `fb-badge ${statusMeta.cls}`, textContent: feedbackLabel(item) })
  ]);
  if (item.publicOnly) {
    bodyEl.replaceChildren(badgeRow, ...(item.devUpdatedAt ? [
      el("p", { className: "feedback-card__meta", textContent: `处理于 ${feedbackTime(item.devUpdatedAt)}` })
    ] : []));
    footerEl.replaceChildren();
    return;
  }

  const envLine = [
    item.authorName ? `提交者：${item.authorName}` : "",
    item.deviceEnv,
    item.contact ? `联系：${item.contact}` : ""
  ]
    .filter(Boolean)
    .join(" · ");
  sections.push(
    el("div", { className: "form-stack", style: "gap: 10px" }, [
      badgeRow,
      envLine ? el("div", { className: "feedback-card__meta", textContent: envLine }) : null
    ])
  );

  if (!state.isAdmin && item.trackingCode) {
    sections.push(
      el("div", { className: "tracking-code-box" }, [
        el("div", {}, [
          el("span", { textContent: "进度追踪回执码：" }),
          el("strong", { className: "mono", textContent: item.trackingCode })
        ]),
        el("button", {
          className: "btn btn--sm",
          type: "button",
          textContent: "复制回执码",
          onClick: async () => {
            try {
              await navigator.clipboard.writeText(item.trackingCode);
              showToast(`已复制回执码 ${item.trackingCode}`);
            } catch {
              showToast(`回执码：${item.trackingCode}`);
            }
          }
        })
      ])
    );
  }

  // Description
  sections.push(
    el("div", {}, [
      el("div", { className: "sheet-section__head" }, [
        el("span", { className: "sheet-section__label", textContent: isBug ? "问题描述与复现" : "需求详情" })
      ]),
      renderReleaseNotes(item.description)
    ])
  );

  // Attachments (Images, Videos, Downloadable Files)
  if (item.attachmentsExpired) {
    sections.push(el("p", { className: "feedback-card__meta", textContent: ATTACHMENTS_EXPIRED_MESSAGE }));
  }
  if (Array.isArray(item.attachments) && item.attachments.length > 0) {
    const galleryItems = [];
    const fileRows = [];

    for (const att of item.attachments) {
      if (att.kind === "image") {
        galleryItems.push(
          el("figure", { className: "media-figure" }, [
            el("a", { href: att.url, target: "_blank", rel: "noopener noreferrer" }, [
              el("img", { src: att.url, alt: att.name })
            ]),
            el("figcaption", {}, [
              el("span", { className: "mono", textContent: att.name }),
              el("a", {
                className: "inline-link",
                href: att.url,
                target: "_blank",
                rel: "noopener noreferrer",
                textContent: `原图 · ${formatBytes(att.size)}`
              })
            ])
          ])
        );
      } else if (att.kind === "video") {
        galleryItems.push(
          el("figure", { className: "media-figure" }, [
            el("video", { src: att.url, controls: "", playsinline: "", preload: "metadata" }),
            el("figcaption", {}, [
              el("span", { className: "mono", textContent: att.name }),
              el("a", {
                className: "inline-link",
                href: att.url,
                download: att.name,
                textContent: `下载视频 · ${formatBytes(att.size)}`
              })
            ])
          ])
        );
      } else {
        fileRows.push(
          el("div", { className: "asset-row" }, [
            el("div", { className: "asset-row__info" }, [
              el("span", { className: "asset-row__name", title: att.name, textContent: att.name }),
              el("span", { className: "asset-row__meta", textContent: [`文件 · ${formatBytes(att.size)}`, att.addedAt ? `补传于 ${feedbackTime(att.addedAt)}` : ""].filter(Boolean).join(" · ") })
            ]),
            el("div", { className: "asset-row__actions" }, [
              el("a", { className: "btn btn--sm", href: att.url, download: att.name, textContent: "下载" })
            ])
          ])
        );
      }
    }

    const attChildren = [];
    if (galleryItems.length > 0) {
      attChildren.push(el("div", { className: "media-gallery" }, galleryItems));
    }
    if (fileRows.length > 0) {
      attChildren.push(el("div", { className: "asset-list" }, fileRows));
    }

    sections.push(
      el("div", {}, [
        el("div", { className: "sheet-section__head" }, [
          el("span", { className: "sheet-section__label", textContent: `附件（${item.attachments.length}）` })
        ]),
        el("div", { className: "form-stack" }, attChildren)
      ])
    );
  }

  let historySection;
  if (item.history?.length) {
    const history = [...item.history].reverse().map(event =>
      el("div", { className: "dev-reply-box" }, [
        el("time", { className: "dev-reply-box__label", datetime: event.at, textContent: feedbackTime(event.at) }),
        el("strong", { textContent: `${LOCAL_REPAIR_LABELS[event.localState] || STATUS_META[event.status]?.label || event.status} · ${PRIORITY_LABELS[event.priority] || "普通"}优先级` }),
        event.deadline ? el("span", { textContent: `计划完成时间 ${feedbackTime(event.deadline)}（本地时间）` }) : null,
        event.rejectionReason ? el("span", { textContent: `驳回原因：${event.rejectionReason}` }) : null,
        event.note ? el("span", { textContent: event.note }) : null
      ])
    );
    historySection = el("details", { className: "form-stack feedback-history", ...(state.isAdmin ? {} : { open: "" }) }, [
      el("summary", { textContent: `处理记录（${history.length}）` }), ...history
    ]);
  }

  if (!state.isAdmin && item.isMine) {
    const remaining = 6 - item.attachments.length;
    const input = el("input", { type: "file", multiple: "", className: "input-control",
      accept: document.getElementById("fb-file-input").accept });
    const message = el("div", { role: "status", className: "feedback-card__meta",
      textContent: remaining > 0 ? `可再上传 ${remaining} 个文件，每个不超过 25 MB。` : "这条反馈已达到 6 个附件上限。" });
    const choose = el("label", { className: "field" }, [
      el("span", { className: "field__label", textContent: "在这条反馈补传日志或附件" }),
      remaining > 0 ? input : null,
      message,
      Date.now() - Date.parse(item.createdAt) > ATTACHMENT_RETENTION_MS ? el("span", {
        className: "feedback-card__meta",
        textContent: "这条工单已超过保留期限，新补传的附件也会在下一次清理时移除。"
      }) : null
    ]);
    input.addEventListener("change", async () => {
      const files = [...input.files];
      if (!files.length) return;
      if (files.length > remaining) {
        message.textContent = `最多还能补传 ${remaining} 个文件，请重新选择。`;
        input.value = "";
        return;
      }
      input.disabled = true;
      try {
        const attachments = [];
        for (const [index, file] of files.entries()) {
          message.textContent = `正在上传 ${index + 1}/${files.length}…`;
          attachments.push(await uploadFeedbackFile(file));
        }
        const res = await fetch(`/api/feedback/${encodeURIComponent(item.id)}/attachments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attachments })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "补传失败");
        const index = state.feedbackItems.findIndex(entry => entry.id === item.id);
        if (index !== -1) state.feedbackItems[index] = data.item;
        if (state.activeFeedbackId === item.id) renderFeedbackDetail();
        renderFeedbackGrid();
        showToast("附件已补传到原反馈");
      } catch (error) {
        message.textContent = error.message;
      } finally {
        input.value = "";
        input.disabled = false;
      }
    });
    sections.push(el("div", { className: "admin-review-box" }, [choose]));
  } else if (!state.isAdmin && !item.isMine && item.trackingCode) {
    sections.push(el("p", { className: "feedback-card__meta",
      textContent: "登录后用此回执码绑定反馈，即可查看附件、补传日志和接收站内更新。" }));
  }

  let reviewActions;
  if (state.isAdmin) {
    const statusSelect = el("select", { className: "select-control", "aria-labelledby": "fb-review-status-label" },
      Object.entries(STATUS_META).map(([value, meta]) =>
        el("option", { value, textContent: meta.label })
      )
    );
    statusSelect.value = item.status;
    const prioritySelect = el("select", { className: "select-control" },
      Object.entries(PRIORITY_LABELS).map(([value, textContent]) => el("option", { value, textContent }))
    );
    prioritySelect.value = item.priority || "normal";
    const deadlineInput = el("input", { className: "input-control", type: "datetime-local" });
    deadlineInput.value = localDeadline(item.deadline);
    const deadlineField = el("label", { className: "field" }, [
      el("span", { className: "field__label", textContent: "计划完成时间（选填，本地时间）" }),
      deadlineInput
    ]);
    const reasonInput = el("textarea", { className: "textarea-control", maxlength: "500",
      placeholder: "例如：超出插件范围、已有替代方案" });
    reasonInput.value = item.rejectionReason || "";
    const reasonField = el("label", { className: "field" }, [
      el("span", { className: "field__label", textContent: "公开驳回原因（选填）" }), reasonInput
    ]);
    const completionHint = el("span", { className: "feedback-card__meta",
      textContent: "设为已完成后，所有访客都可看到这条反馈的标题和状态。" });
    const syncReviewFields = () => {
      deadlineField.hidden = prioritySelect.value !== "urgent";
      reasonField.hidden = statusSelect.value !== "rejected";
      completionHint.hidden = statusSelect.value !== "completed";
    };
    prioritySelect.addEventListener("change", syncReviewFields);
    statusSelect.addEventListener("change", syncReviewFields);
    syncReviewFields();

    const noteInput = el("textarea", {
      className: "textarea-control",
      placeholder: "填写审核结论或计划修复版本（提交者可见）…",
      style: "min-height: 84px"
    });
    noteInput.value = item.devNote || "";

    const saveBtn = el("button", {
      className: "btn btn--primary btn--sm",
      type: "button",
      textContent: "保存审核结果",
      onClick: async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = "保存中…";
        try {
          const res = await fetch(`/api/feedback/${encodeURIComponent(item.id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              status: statusSelect.value,
              priority: prioritySelect.value,
              deadline: prioritySelect.value === "urgent" && deadlineInput.value
                ? new Date(deadlineInput.value).toISOString() : "",
              rejectionReason: reasonInput.value,
              devNote: noteInput.value
            })
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "保存失败");
          await fetchFeedbackList(state.feedbackPage);
          showToast("审核状态已更新");
        } catch (err) {
          showToast(err.message || "审核保存失败");
        } finally {
          saveBtn.disabled = false;
          saveBtn.textContent = "保存审核结果";
        }
      }
    });

    const delBtn = el("button", {
      className: "btn btn--sm btn--danger-outline",
      type: "button",
      textContent: "删除记录",
      onClick: async () => {
        if (!window.confirm(`确定删除「${item.title}」及其附件？`)) return;
        delBtn.disabled = true;
        try {
          const res = await fetch(`/api/feedback/${encodeURIComponent(item.id)}`, {
            method: "DELETE"
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || "删除失败");
          state.feedbackItems = state.feedbackItems.filter((x) => x.id !== item.id);
          closeFeedbackDetail();
          renderFeedbackGrid();
          await fetchFeedbackList(state.feedbackPage);
          showToast("已删除该条反馈及附件");
        } catch (err) {
          showToast(err.message || "删除失败");
          delBtn.disabled = false;
        }
      }
    });

    sections.push(
      el("div", { className: "admin-review-box" }, [
        el("label", { className: "field" }, [
          el("span", { id: "fb-review-status-label", className: "field__label", textContent: "处理状态" }),
          statusSelect,
          completionHint
        ]),
        reasonField,
        el("label", { className: "field" }, [
          el("span", { className: "field__label", textContent: "优先级" }), prioritySelect
        ]),
        deadlineField,
        el("label", { className: "field" }, [
          el("span", { className: "field__label", textContent: "公开回复" }),
          noteInput
        ])
      ])
    );
    reviewActions = [delBtn, saveBtn];
  }

  if (historySection) sections.push(historySection);
  if (bodyEl) bodyEl.replaceChildren(...sections);

  if (footerEl) {
    footerEl.replaceChildren(...(reviewActions || [
      el("span", { className: "mono", textContent: item.id }),
      el("button", {
        className: "inline-link",
        type: "button",
        style: "background:none;border:0;padding:0;font:inherit",
        textContent: "你是开发者？点击登录审核",
        onClick: () => openAdminLogin()
      })
    ]));
  }
}

function openFeedbackDetail(id) {
  const item = state.feedbackItems.find((i) => i.id === id);
  if (!item) return;
  state.previousFocusEl = document.activeElement;
  state.activeFeedbackId = id;
  document.getElementById("feedback-board-root").inert = true;

  if (!state.isAdmin && item.isMine && item.hasUpdate) {
    item.hasUpdate = false;
    if (state.myStats && state.myStats.unread > 0) {
      state.myStats.unread -= 1;
    }
    updateUserAccountUI();
    renderFeedbackGrid();
    fetch(`/api/feedback/${encodeURIComponent(id)}/seen`, { method: "POST" }).catch(() => {});
  }

  renderFeedbackDetail();
  document.getElementById("fb-detail-body").scrollTop = 0;

  const root = document.getElementById("feedback-detail-root");
  const sheet = document.getElementById("fb-detail-sheet");
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  syncBodyOverlayLock();
  if (sheet) requestAnimationFrame(() => sheet.focus());
}

function closeFeedbackDetail() {
  const root = document.getElementById("feedback-detail-root");
  if (!root || !state.activeFeedbackId) return;
  state.activeFeedbackId = null;
  document.getElementById("feedback-board-root").inert = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  syncBodyOverlayLock();
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

/* --- User Account Login / Register Dialog --- */
function setUserAuthMode(mode) {
  state.userAuthMode = mode === "register" ? "register" : "login";
  const isReg = state.userAuthMode === "register";

  const seg = document.getElementById("user-auth-mode-seg");
  if (seg) {
    for (const btn of seg.querySelectorAll("button[data-auth-mode]")) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-auth-mode") === state.userAuthMode ? "true" : "false");
    }
  }
  requestAnimationFrame(() => updateGenericSegmentIndicator("user-auth-mode-seg", "user-auth-mode-indicator"));

  const titleEl = document.getElementById("user-auth-title");
  const displayField = document.getElementById("user-auth-display-field");
  const passInput = document.getElementById("user-auth-password");
  const submitBtn = document.getElementById("user-auth-submit");

  if (titleEl) titleEl.textContent = isReg ? "注册 Naloia 账号" : "登录 Naloia 账号";
  if (displayField) displayField.hidden = !isReg;
  if (passInput) passInput.setAttribute("autocomplete", isReg ? "new-password" : "current-password");
  if (submitBtn) submitBtn.textContent = isReg ? "注册并关联我的提交" : "登录并查看进度";
}

function openUserAuth(mode = "login") {
  state.previousFocusEl = document.activeElement;
  state.userAuthOpen = true;
  setUserAuthMode(mode);

  const savedCodes = getSavedTrackingCodes();
  const tipEl = document.getElementById("user-auth-claim-tip");
  if (tipEl) {
    if (savedCodes.length > 0) {
      tipEl.hidden = false;
      tipEl.textContent = `检测到本机已有 ${savedCodes.length} 条免登录提交的反馈记录，登录或注册后将自动绑定到你的账号。`;
    } else {
      tipEl.hidden = true;
    }
  }

  const root = document.getElementById("user-auth-root");
  const input = document.getElementById("user-auth-username");
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  syncBodyOverlayLock();
  if (input) requestAnimationFrame(() => input.focus());
}

function closeUserAuth() {
  const root = document.getElementById("user-auth-root");
  if (!root || !state.userAuthOpen) return;
  state.userAuthOpen = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  syncBodyOverlayLock();
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

async function logoutUser() {
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch {}
  state.user = null;
  state.feedbackScope = "all";
  closeFeedbackDetail();
  state.myStats = { total: 0, unread: 0 };
  updateUserAccountUI();
  await fetchFeedbackList();
  showToast("已退出用户账号");
}

async function markAllFeedbackSeen() {
  if (!state.user) return;
  try {
    const res = await fetch("/api/feedback/mark-seen", { method: "POST" });
    if (!res.ok) throw new Error("操作失败");
    state.myStats.unread = 0;
    for (const item of state.feedbackItems) {
      if (item.isMine) item.hasUpdate = false;
    }
    updateUserAccountUI();
    renderFeedbackGrid();
    showToast("已将所有反馈更新标为已读");
  } catch {
    showToast("标记已读失败，请重试");
  }
}

/* --- Developer-only video utility --- */
let videoResolveController;
let videoDownloadController;
let savedVideoObjectUrl;
function clearSavedVideoUrl() {
  if (savedVideoObjectUrl) URL.revokeObjectURL(savedVideoObjectUrl);
  savedVideoObjectUrl = null;
  document.getElementById("save-video-mp4")?.remove();
}
function updateVideoToolUI(isAdmin) {
  const panel = document.getElementById("developer-video-tool");
  panel.hidden = !isAdmin;
  if (!isAdmin) {
    clearSavedVideoUrl();
    videoResolveController?.abort();
    videoDownloadController?.abort();
    videoResolveController = null;
    videoDownloadController = null;
    document.getElementById("developer-video-details").open = false;
    document.getElementById("developer-video-form").reset();
    document.getElementById("developer-video-results").replaceChildren();
    document.getElementById("developer-video-status").textContent = "";
    document.getElementById("developer-video-submit").disabled = false;
  }
}

async function ensureVideoAdmin(signal) {
  const response = await fetch("/api/admin/video/version", {cache:"no-store", signal});
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    state.isAdmin = false;
    updateAdminButtonUI(); updateUserAccountUI();
    showToast("开发者会话已过期，请重新登录");
    throw new Error("请重新登录开发者");
  }
  if (!response.ok || !data.isAdmin || data.version !== "20261230.2") {
    throw new Error("视频工具前后端版本未同步，请稍后刷新官网（需要 20261230.2）");
  }
}

async function videoPost(endpoint, body, signal) {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal
  });
  if (response.status === 401) {
    state.isAdmin = false; updateAdminButtonUI(); updateUserAccountUI();
    showToast("开发者会话已过期，请重新登录");
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    const error = new Error(data.error || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.upstreamStatus = data.upstreamStatus;
    error.retryAfterMs = data.retryAfterMs;
    error.retryable = data.retryable === true || [408,429,500,503,504].includes(response.status);
    throw error;
  }
  return response;
}

function formatVideoProgress(label,count,total,bytes,startedAt,rate) {
  const seconds = Math.max((performance.now()-startedAt)/1000,0.1);
  return `${label} ${Math.floor(count/total*100)}% · ${count}/${total} 分片 · ${formatBytes(bytes) || "0 KB"} · ${formatBytes(rate ?? bytes/seconds) || "0 KB"}/s`;
}

async function downloadWorkerHls(source, signal, status) {
  let plan = source;
  if (!plan.segmentCount || !plan.fingerprint || !plan.batchSize) {
    const response = await videoPost("/api/admin/video/resolve", {url:source.url}, signal);
    const data = await response.json();
    plan = data.sources?.find(item => item.format === "HLS" && item.segmentCount);
    if (!plan) throw new Error("未识别到支持的 M3U8 清单");
  }
  const startedAt = performance.now();
  return downloadWorkerBatches(plan,signal,(count,total,bytes) => {
    status.textContent = formatVideoProgress("服务器并行下载",count,total,bytes,startedAt);
  },async(start,activeSignal,attempt) => {
    const request={url:plan.url,start,fingerprint:plan.fingerprint};
    const ticket=attempt===0 ? plan.batchTickets?.[start/plan.batchSize] : null;
    try {
      return await videoPost("/api/admin/video/hls-chunk",{...request,ticket:ticket || undefined},activeSignal);
    } catch(error) {
      // A CDN may rotate signed URLs before the ticket itself expires. Reload
      // only this affected batch; the server still verifies its fingerprint.
      if(!ticket || activeSignal.aborted || ![400,401,403,404,410].includes(error.upstreamStatus))throw error;
      return videoPost("/api/admin/video/hls-chunk",request,activeSignal);
    }
  });
}

async function fetchHls(source, signal, status) {
  const direct = async () => {
    const plan = source.localPlan || await resolveBrowserHls(source.url,signal);
    const startedAt = performance.now();
    return downloadBrowserHls(plan,signal,(count,total,bytes,route,rate) => {
      status.textContent = formatVideoProgress(route,count,total,bytes,startedAt,rate);
    }, fetch, async (segment, signal) => {
      const key = segment.key ? {
        url:segment.key.url,iv:[...segment.key.iv].map(x=>x.toString(16).padStart(2,"0")).join("")
      } : null;
      const response = await videoPost("/api/admin/video/hls-segment",{url:segment.url,key},signal);
      return readBytes(response,16*1024*1024);
    });
  };
  status.textContent = "正在读取 M3U8 清单…";
  try {
    return source.localPlan ? await direct() : await downloadWorkerHls(source,signal,status);
  } catch (firstError) {
    if (signal.aborted || !state.isAdmin || firstError.status === 413 || firstError.upstreamStatus === 429 || firstError.status === 429 || /256 MB/.test(firstError.message)) throw firstError;
    status.textContent = source.localPlan ? "浏览器直连失败，尝试服务器下载…" : "服务器下载失败，尝试浏览器直连…";
    try {
      return source.localPlan ? await downloadWorkerHls(source,signal,status) : await direct();
    } catch (secondError) {
      throw new Error(`下载失败：${firstError.message}；备用方式：${secondError.message}`);
    }
  }
}

async function remuxMp4(blob, signal, status) {
  signal.throwIfAborted();
  status.textContent = "正在生成 MP4…";
  const worker = new Worker(new URL("./video-mp4.js?v=20261230.1", import.meta.url), {type:"module"});
  let abort;
  try {
    return await new Promise((resolve,reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort",abort,{once:true});
      worker.onerror = () => reject(new Error("MP4 转换器加载或运行失败，请刷新后重试。"));
      worker.onmessage = ({data}) => {
        if (data.error) reject(new Error(data.error));
        else if (data.mp4) resolve(data.mp4);
        else status.textContent = `正在生成 MP4 · ${data.progress}%`;
      };
      worker.postMessage(blob);
    });
  } finally {
    signal.removeEventListener("abort",abort);
    worker.terminate();
  }
}

async function downloadMp4(source, button, status) {
  if (!state.isAdmin || videoDownloadController) return;
  const controller = new AbortController();
  videoDownloadController = controller;
  button.disabled = true;
  clearSavedVideoUrl();
  const signal = controller.signal;
  try {
    await ensureVideoAdmin(signal);
    let blob;
    if (source.format === "HLS") {
      ({blob} = await fetchHls(source,signal,status));
    } else {
      status.textContent = "正在下载视频…";
      const response = await videoPost("/api/admin/video/download",{url:source.url},signal);
      blob = new Blob([await readBytes(response,MAX_BROWSER_BYTES)],{type:"video/mp2t"});
    }
    const mp4 = await remuxMp4(blob,signal,status);
    if (signal.aborted || !state.isAdmin) return;
    const url = URL.createObjectURL(mp4);
    savedVideoObjectUrl = url;
    // Keep the same link for a second tap if iOS blocks the automatic download.
    const link = el("a",{id:"save-video-mp4",href:url,download:"naloia-video.mp4",
      className:"btn btn--primary btn--sm",textContent:"保存 MP4 视频"});
    document.getElementById("developer-video-results").append(link);
    link.click();
    status.textContent = `MP4 已生成 · ${formatBytes(mp4.size)}。若未自动下载，请点“保存 MP4 视频”。`;
    setTimeout(() => {
      if (savedVideoObjectUrl === url) {
        clearSavedVideoUrl();
        status.textContent = "保存链接已过期，请重新下载。";
      }
    }, 300000);
  } catch (error) {
    if (!signal.aborted && state.isAdmin) status.textContent = error.message || "下载失败，请重新解析";
  } finally {
    if (videoDownloadController === controller) videoDownloadController = null;
    button.disabled = false;
  }
}

function initVideoTool() {
  const form = document.getElementById("developer-video-form");
  const results = document.getElementById("developer-video-results");
  const status = document.getElementById("developer-video-status");
  const button = document.getElementById("developer-video-submit");
  form.addEventListener("input", () => {
    clearSavedVideoUrl();
    videoResolveController?.abort();
    videoDownloadController?.abort();
    videoResolveController = null;
    videoDownloadController = null;
    button.disabled = false;
    results.replaceChildren();
    status.textContent = "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.isAdmin) return;
    clearSavedVideoUrl();
    videoDownloadController?.abort();
    videoResolveController?.abort();
    const controller = new AbortController();
    videoResolveController = controller;
    button.disabled = true;
    results.replaceChildren();
    status.textContent = "正在解析…";
    try {
      const videoUrl = normalizeVideoInput(document.getElementById("developer-video-url").value);
      await ensureVideoAdmin(controller.signal);
      let data;
      let localError;
      if (mediaExtension(new URL(videoUrl)) === "m3u8") {
        status.textContent = "正在尝试浏览器直连 M3U8…";
        try {
          const localPlan = await resolveBrowserHls(videoUrl,controller.signal);
          data = {sources:[{url:videoUrl,format:"HLS",downloadable:true,segmentCount:localPlan.segments.length,
            duration:Math.round(localPlan.duration),localPlan}]};
        } catch (error) {
          if (controller.signal.aborted) throw error;
          localError = error;
        }
      }
      if (!data) {
        status.textContent = "正在通过服务器解析…";
        try {
          const response = await videoPost("/api/admin/video/resolve",{url:videoUrl},controller.signal);
          data = await response.json();
        } catch (error) {
          if (videoResolveController !== controller || !state.isAdmin) return;
          status.textContent = localError ? `直连失败：${localError.message}；服务器：${error.message}` : error.message;
          results.replaceChildren(el("a",{href:videoUrl,target:"_blank",rel:"noopener noreferrer",className:"btn btn--sm",textContent:"在浏览器打开原链接"}));
          return;
        }
      }
      if (videoResolveController !== controller || !state.isAdmin) return;
      const sources = Array.isArray(data.sources) ? data.sources : [];
      const douyin = /(^|\.)(douyin\.com|iesdouyin\.com)$/i.test(new URL(videoUrl).hostname);
      status.textContent = sources.length ? (sources[0].localPlan ? "浏览器直连成功，已识别 M3U8 清单" : `识别到 ${sources.length} 个视频来源`) :
        douyin ? "抖音链接已识别，网页未返回公开视频数据。可打开原页面使用平台下载，或粘贴视频直链。" :
        "未识别到公开视频文件地址；可打开原网页或提供直接视频链接。";
      if (!sources.length) {
        results.replaceChildren(el("a",{href:data.pageUrl||videoUrl,target:"_blank",rel:"noopener noreferrer",className:"btn btn--sm",textContent:"打开原网页"}));
        return;
      }
      results.replaceChildren(...sources.map((source, index) => {
        const row = el("div", { className: "video-tool__result" }, [
          el("div", {}, [
            el("strong", { textContent: `视频 ${index + 1} · ${source.format}` }),
            el("p", { className: "field__hint", textContent: new URL(source.url).hostname })
          ])
        ]);
        if (["HLS","TS"].includes(source.format) && source.downloadable) {
          const downloadBtn = el("button", {
            type: "button", className: "btn btn--primary btn--sm",
            textContent: "下载 MP4 视频",
            onClick: () => downloadMp4(source, downloadBtn, status)
          });
          row.append(downloadBtn);
          if (source.segmentCount) row.firstElementChild.append(
            el("p", { className: "field__hint", textContent: `${source.segmentCount} 个分片 · ${Math.floor(source.duration/60)} 分 ${source.duration%60} 秒` })
          );
        } else if (source.downloadable) {
          const download = el("form", { method: "post", action: "/api/admin/video/download", target: "_blank" }, [
            el("input", { type: "hidden", name: "url", value: source.url }),
            el("button", { type: "submit", className: "btn btn--sm", textContent: "下载视频" })
          ]);
          download.addEventListener("submit", event => {
            if (!state.isAdmin) event.preventDefault();
          });
          row.append(download);
          row.append(el("a",{href:source.url,target:"_blank",rel:"noopener noreferrer",
            className:"btn btn--sm",textContent:"浏览器打开"}));
        } else {
          row.append(el("span", { className: "field__hint", textContent: "暂不支持该格式" }));
        }
        return row;
      }));
    } catch (error) {
      if (controller.signal.aborted || !state.isAdmin) return;
      status.textContent = error.message || "解析失败，请重试";
    } finally {
      if (videoResolveController === controller) {
        videoResolveController = null;
        button.disabled = false;
      }
    }
  });
}

/* --- Developer Login Dialog --- */
function openAdminLogin() {
  state.previousFocusEl = document.activeElement;
  state.adminLoginOpen = true;
  const root = document.getElementById("admin-login-root");
  const input = document.getElementById("admin-password-input");
  if (input) input.value = "";
  if (root) {
    root.setAttribute("data-open", "true");
    root.setAttribute("aria-hidden", "false");
  }
  syncBodyOverlayLock();
  if (input) requestAnimationFrame(() => input.focus());
}

function closeAdminLogin() {
  const root = document.getElementById("admin-login-root");
  if (!root || !state.adminLoginOpen) return;
  state.adminLoginOpen = false;
  root.setAttribute("data-open", "false");
  root.setAttribute("aria-hidden", "true");
  syncBodyOverlayLock();
  if (state.previousFocusEl && typeof state.previousFocusEl.focus === "function") {
    state.previousFocusEl.focus();
  }
}

async function logoutAdmin() {
  try {
    const res = await fetch("/api/admin/logout", { method: "POST" });
    if (!res.ok) throw new Error("退出失败");
    ++feedbackRequestId;
    state.isAdmin = false;
    closeFeedbackDetail();
    state.feedbackItems = [];
    updateAdminButtonUI();
    updateUserAccountUI();
    renderFeedbackGrid();
    await fetchFeedbackList();
    showToast("已退出开发者模式");
  } catch {
    showToast("退出失败，请重试");
  }
}

function initFeedbackModule() {
  const navFeedbackBtn = document.getElementById("nav-feedback-btn");
  const topbarUserBtn = document.getElementById("topbar-user-btn");
  const heroBugBtn = document.getElementById("hero-open-bug-btn");
  const heroFeatBtn = document.getElementById("hero-open-feature-btn");
  const heroBoardBtn = document.getElementById("hero-open-board-btn");
  const heroMyBtn = document.getElementById("hero-my-feedback-btn");
  const boardCloseBtn = document.getElementById("fb-board-close-btn");
  const boardBackdrop = document.getElementById("fb-board-backdrop");
  const openBugBtn = document.getElementById("open-bug-btn");
  const openFeatBtn = document.getElementById("open-feature-btn");
  const boardUserBtn = document.getElementById("board-user-auth-btn");
  const adminBtn = document.getElementById("admin-auth-btn");
  const viewMineBtn = document.getElementById("user-view-mine-btn");
  const markSeenBtn = document.getElementById("user-mark-seen-btn");

  if (navFeedbackBtn) navFeedbackBtn.addEventListener("click", () => openFeedbackBoard());
  if (heroBoardBtn) heroBoardBtn.addEventListener("click", () => openFeedbackBoard());
  if (heroMyBtn) {
    heroMyBtn.addEventListener("click", () => {
      if (state.user) openFeedbackBoard("mine");
      else openUserAuth("login");
    });
  }
  if (topbarUserBtn) {
    topbarUserBtn.addEventListener("click", () => {
      if (state.user) openFeedbackBoard("mine");
      else openUserAuth("login");
    });
  }
  if (boardUserBtn) {
    boardUserBtn.addEventListener("click", () => {
      if (state.user) logoutUser();
      else openUserAuth("login");
    });
  }
  if (viewMineBtn) {
    viewMineBtn.addEventListener("click", () => {
      state.feedbackScope = "mine";
      fetchFeedbackList();
    });
  }
  if (markSeenBtn) markSeenBtn.addEventListener("click", markAllFeedbackSeen);
  if (heroBugBtn) heroBugBtn.addEventListener("click", () => openFeedbackSubmit("bug"));
  if (heroFeatBtn) heroFeatBtn.addEventListener("click", () => openFeedbackSubmit("feature"));
  if (boardCloseBtn) boardCloseBtn.addEventListener("click", closeFeedbackBoard);
  if (boardBackdrop) boardBackdrop.addEventListener("click", closeFeedbackBoard);
  if (openBugBtn) openBugBtn.addEventListener("click", () => openFeedbackSubmit("bug"));
  if (openFeatBtn) openFeatBtn.addEventListener("click", () => openFeedbackSubmit("feature"));
  if (adminBtn) {
    adminBtn.addEventListener("click", () => {
      if (state.isAdmin) logoutAdmin();
      else openAdminLogin();
    });
  }
  const cleanupBtn = document.getElementById("feedback-cleanup-btn");
  cleanupBtn.addEventListener("click", async () => {
    if (!window.confirm(`确定永久清理提交超过 ${ATTACHMENT_RETENTION_DAYS} 天的工单附件？工单文字和处理记录会保留。`)) return;
    cleanupBtn.disabled = true;
    try {
      const res = await fetch("/api/admin/feedback/cleanup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "清理失败，请重试");
      await fetchFeedbackList(state.feedbackPage);
      showToast(data.cleaned ? `已清理 ${data.cleaned} 条工单的过期附件` : "没有待清理的过期附件");
    } catch (error) {
      showToast(error.message || "清理失败，请重试");
    } finally {
      cleanupBtn.disabled = false;
    }
  });

  // Tracking code lookup & claim
  const trackForm = document.getElementById("feedback-track-form");
  const trackInput = document.getElementById("feedback-track-input");
  const claimBtn = document.getElementById("feedback-claim-btn");
  if (trackForm && trackInput) {
    trackForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const code = trackInput.value.trim().toUpperCase();
      if (!code) {
        showToast("请输入回执码，例如 NL-XXXXXX");
        return;
      }
      try {
        const res = await fetch(`/api/feedback/track?code=${encodeURIComponent(code)}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "查询失败");
        if (data.item) {
          const existsIdx = state.feedbackItems.findIndex((i) => i.id === data.item.id);
          if (existsIdx >= 0) state.feedbackItems[existsIdx] = data.item;
          else state.feedbackItems.unshift(data.item);
          openFeedbackDetail(data.item.id);
        }
      } catch (err) {
        showToast(err.message || "未找到对应回执码");
      }
    });
  }
  if (claimBtn && trackInput) {
    claimBtn.addEventListener("click", async () => {
      if (!state.user) {
        openUserAuth("login");
        return;
      }
      const code = trackInput.value.trim().toUpperCase();
      if (!code) {
        showToast("请先输入回执码");
        return;
      }
      try {
        const res = await fetch("/api/feedback/claim", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ trackingCode: code })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "绑定失败");
        trackInput.value = "";
        showToast("已绑定到你的账号");
        await fetchFeedbackList();
      } catch (err) {
        showToast(err.message || "绑定失败");
      }
    });
  }

  // Board segmented type filter
  const typeSeg = document.getElementById("feedback-type-segmented");
  if (typeSeg) {
    typeSeg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-fb-type]");
      if (!btn) return;
      state.feedbackTypeFilter = btn.getAttribute("data-fb-type") || "all";
      for (const b of typeSeg.querySelectorAll("button[data-fb-type]")) {
        b.setAttribute("aria-pressed", b === btn ? "true" : "false");
      }
      updateGenericSegmentIndicator("feedback-type-segmented", "feedback-type-indicator");
      fetchFeedbackList();
    });
  }

  const pluginFilter = document.getElementById("feedback-plugin-filter");
  const statusFilter = document.getElementById("feedback-status-filter");
  document.getElementById("feedback-scope-filter").addEventListener("change", (e) => {
    state.feedbackScope = e.target.value;
    fetchFeedbackList();
  });
  if (pluginFilter) {
    pluginFilter.addEventListener("change", (e) => {
      state.feedbackPluginFilter = e.target.value;
      fetchFeedbackList();
    });
  }
  if (statusFilter) {
    statusFilter.addEventListener("change", (e) => {
      state.feedbackStatusFilter = e.target.value;
      fetchFeedbackList();
    });
  }

  // Submit Sheet controls
  const submitClose = document.getElementById("fb-submit-close-btn");
  const submitCancel = document.getElementById("fb-cancel-btn");
  const submitBackdrop = document.getElementById("fb-submit-backdrop");
  if (submitClose) submitClose.addEventListener("click", closeFeedbackSubmit);
  if (submitCancel) submitCancel.addEventListener("click", closeFeedbackSubmit);
  if (submitBackdrop) submitBackdrop.addEventListener("click", closeFeedbackSubmit);

  const formTypeSeg = document.getElementById("fb-form-type-seg");
  if (formTypeSeg) {
    formTypeSeg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-submit-type]");
      if (!btn) return;
      setSubmitType(btn.getAttribute("data-submit-type"));
    });
  }

  // Dropzone & File Input
  const dropzone = document.getElementById("fb-dropzone");
  const fileInput = document.getElementById("fb-file-input");
  if (dropzone && fileInput) {
    dropzone.addEventListener("click", () => fileInput.click());
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.setAttribute("data-dragover", "true");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.setAttribute("data-dragover", "false");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.setAttribute("data-dragover", "false");
      if (e.dataTransfer && e.dataTransfer.files) {
        handleSelectedFiles(e.dataTransfer.files);
      }
    });
    fileInput.addEventListener("change", () => {
      if (fileInput.files) handleSelectedFiles(fileInput.files);
      fileInput.value = "";
    });
  }

  // Submit Form handler
  const form = document.getElementById("fb-submit-form");
  if (form) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (state.uploadingCount > 0) {
        showToast("请等待附件上传完成");
        return;
      }

      const submitBtn = document.getElementById("fb-submit-btn");
      const fd = new FormData(form);
      const payload = {
        type: state.submitType,
        pluginId: String(fd.get("pluginId") || "fanqiex"),
        pluginVersion: String(fd.get("pluginVersion") || ""),
        deviceEnv: String(fd.get("deviceEnv") || ""),
        title: String(fd.get("title") || "").trim(),
        description: String(fd.get("description") || "").trim(),
        contact: String(fd.get("contact") || "").trim(),
        website: String(fd.get("website") || ""),
        attachments: state.pendingAttachments
      };

      if (payload.title.length < 2) {
        showToast("请填写至少 2 个字的标题");
        return;
      }
      if (payload.description.length < 4) {
        showToast("请填写详细描述");
        return;
      }

      if (payload.type === "bug" && !updateLogStatus()) {
        document.getElementById("fb-dropzone").focus();
        document.getElementById("fb-log-status").scrollIntoView({ block: "nearest" });
        return;
      }
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = "提交中…";
      }

      try {
        const res = await fetch("/api/feedback", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "提交失败");

        form.reset();
        state.pendingAttachments = [];
        state.uploadError = "";
        renderPendingUploads();
        closeFeedbackSubmit();
        const code = data.item && data.item.trackingCode ? data.item.trackingCode : "";
        if (code) saveTrackingCode(code);
        showFeedbackSuccess(code, Boolean(data.item?.isMine));
        if (data.item?.logReview) document.getElementById("feedback-success-message").prepend("日志待人工核实。");
        await fetchFeedbackList();
      } catch (err) {
        showToast(err.message || "提交失败，请重试");
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = "提交到反馈看板";
        }
      }
    });
  }

  // Detail Sheet close
  const detailClose = document.getElementById("fb-detail-close-btn");
  const detailBackdrop = document.getElementById("fb-detail-backdrop");
  if (detailClose) detailClose.addEventListener("click", closeFeedbackDetail);
  if (detailBackdrop) detailBackdrop.addEventListener("click", closeFeedbackDetail);

  // User Login / Register Dialog
  const userAuthClose = document.getElementById("user-auth-close-btn");
  const userAuthCancel = document.getElementById("user-auth-cancel");
  const userAuthBackdrop = document.getElementById("user-auth-backdrop");
  const userAuthModeSeg = document.getElementById("user-auth-mode-seg");
  const userAuthForm = document.getElementById("user-auth-form");
  if (userAuthClose) userAuthClose.addEventListener("click", closeUserAuth);
  if (userAuthCancel) userAuthCancel.addEventListener("click", closeUserAuth);
  if (userAuthBackdrop) userAuthBackdrop.addEventListener("click", closeUserAuth);
  if (userAuthModeSeg) {
    userAuthModeSeg.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-auth-mode]");
      if (!btn) return;
      setUserAuthMode(btn.getAttribute("data-auth-mode"));
    });
  }
  if (userAuthForm) {
    userAuthForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const usernameEl = document.getElementById("user-auth-username");
      const displayEl = document.getElementById("user-auth-displayname");
      const passwordEl = document.getElementById("user-auth-password");
      const submitBtn = document.getElementById("user-auth-submit");

      const username = usernameEl ? usernameEl.value.trim() : "";
      const displayName = displayEl ? displayEl.value.trim() : "";
      const password = passwordEl ? passwordEl.value : "";
      const isReg = state.userAuthMode === "register";

      if (username.length < 2) {
        showToast("请输入至少 2 个字符的用户名");
        return;
      }
      if (password.length < 6) {
        showToast("密码至少需要 6 位");
        return;
      }

      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = isReg ? "注册中…" : "登录中…";
      }

      try {
        const endpoint = isReg ? "/api/auth/register" : "/api/auth/login";
        const body = {
          username,
          password,
          claimTrackingCodes: getSavedTrackingCodes()
        };
        if (isReg && displayName) body.displayName = displayName;

        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "操作失败");

        state.user = data.user || null;
        state.myStats = data.myStats || { total: 0, unread: 0 };
        clearSavedTrackingCodes();
        if (passwordEl) passwordEl.value = "";
        closeUserAuth();
        openFeedbackBoard();

        const claimMsg = data.claimedCount > 0 ? `，已自动关联 ${data.claimedCount} 条历史反馈` : "";
        showToast(`${isReg ? "注册成功" : "登录成功"}${claimMsg}`);
      } catch (err) {
        showToast(err.message || "账号验证失败");
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = isReg ? "注册并关联我的提交" : "登录并查看进度";
        }
      }
    });
  }

  // Admin Login Dialog
  const loginClose = document.getElementById("admin-login-close-btn");
  const loginCancel = document.getElementById("admin-login-cancel");
  const loginBackdrop = document.getElementById("admin-login-backdrop");
  const loginForm = document.getElementById("admin-login-form");
  if (loginClose) loginClose.addEventListener("click", closeAdminLogin);
  if (loginCancel) loginCancel.addEventListener("click", closeAdminLogin);
  if (loginBackdrop) loginBackdrop.addEventListener("click", closeAdminLogin);

  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("admin-password-input");
      const btn = document.getElementById("admin-login-submit");
      const password = input ? input.value : "";
      if (!password) return;

      if (btn) {
        btn.disabled = true;
        btn.textContent = "验证中…";
      }
      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "验证失败");
        state.isAdmin = true;
        closeAdminLogin();
        const loaded = await openFeedbackBoard();
        if (loaded) showToast(state.isAdmin ? "已进入开发者审核模式" : "开发者会话未生效，请允许本站使用 Cookie 后重新登录");
      } catch (err) {
        showToast(err.message || "口令错误");
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "验证并进入开发者模式";
        }
      }
    });
  }

  fetchFeedbackList();
  window.setInterval(() => {
    if (state.user && !state.isAdmin && !state.activeFeedbackId && !document.hidden) fetchFeedbackList();
  }, 30000);
}

initThemeToggle();
initSegmentedControl();
initDetailSheet();
initCommandPalette();
initVideoTool();
async function openRepairTicket(id) {
  if (!state.feedbackItems.some(i=>i.id===id)) {
    const res=await fetch("/api/ai-admin/tickets/"+encodeURIComponent(id)+"/original",{cache:"no-store"});
    if (!res.ok) return showToast("工单已移除或需要重新登录");
    const {item,simulation}=await res.json();
    if (simulation) return alert("模拟审批 · "+simulation.ticket+"\n"+simulation.note+"\n"+simulation.sha);
    state.feedbackItems.push(item);
  }
  openFeedbackDetail(id);
}
const repairDetails=document.querySelector("#repair-panel details");
repairDetails.ontoggle=()=>{if(repairDetails.open && state.isAdmin) repairCenter(openRepairTicket);};
initFeedbackModule();
initRewardDialogs();

const refreshBtn = document.getElementById("refresh-btn");
if (refreshBtn) {
  refreshBtn.addEventListener("click", () => syncReleases(true));
}

syncReleases(false);

