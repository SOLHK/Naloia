const state = {
  plugins: [],
  filter: "all",
  selectedTagByPlugin: {},
  openNotesByPlugin: {}
};

function formatBytes(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return "-";
  if (num >= 1024 * 1024) {
    return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${Math.round(num / 1024)} KB`;
}

function formatDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function shortVersion(tag) {
  if (!tag) return "";
  return tag.replace(/^Dye_/i, "v");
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

function getActiveRelease(plugin) {
  const chosenTag = state.selectedTagByPlugin[plugin.id];
  if (chosenTag && Array.isArray(plugin.releases)) {
    const found = plugin.releases.find((r) => r.tag === chosenTag);
    if (found) return found;
  }
  return plugin.latest || (plugin.releases && plugin.releases[0]) || null;
}

function renderHeroBoard() {
  const list = document.getElementById("hero-board-list");
  if (!list || state.plugins.length === 0) return;

  list.replaceChildren();
  for (const plugin of state.plugins) {
    const latest = plugin.latest;
    const primaryAsset = latest && latest.assets && latest.assets[0];

    const row = el("li", { className: "station-row" }, [
      el("div", { className: "station-row__id" }, [
        el("span", { className: `swatch swatch--${plugin.swatch}`, "aria-hidden": "true" }),
        el("div", {}, [
          el("a", {
            className: "station-row__name",
            href: `#plugin-${plugin.id}`,
            textContent: plugin.name
          }),
          el("div", { className: "station-row__host", textContent: plugin.hostApp })
        ])
      ]),
      el("span", {
        className: "station-row__ver num",
        textContent: latest ? shortVersion(latest.tag) : "-"
      }),
      primaryAsset
        ? el("a", {
            className: "station-row__go",
            href: primaryAsset.proxyUrl,
            textContent: "下载"
          })
        : el("a", {
            className: "station-row__go",
            href: plugin.repoUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            textContent: "仓库"
          })
    ]);

    list.appendChild(row);
  }
}

function renderPluginPanel(plugin) {
  const release = getActiveRelease(plugin);
  const releases = Array.isArray(plugin.releases) && plugin.releases.length > 0 ? plugin.releases : release ? [release] : [];
  const notesOpen = Boolean(state.openNotesByPlugin[plugin.id]);

  const highlightsList =
    Array.isArray(plugin.highlights) && plugin.highlights.length > 0
      ? el(
          "ul",
          { className: "plugin-highlights" },
          plugin.highlights.map((item) => el("li", { textContent: item }))
        )
      : null;

  const selectEl = el(
    "select",
    {
      className: "release-select",
      "aria-label": `${plugin.name} 历史版本`,
      onChange: (e) => {
        state.selectedTagByPlugin[plugin.id] = e.target.value;
        renderPluginStack();
      }
    },
    releases.map((r) => {
      const suffix = r.prerelease ? " (测试版)" : " (正式版)";
      const option = el("option", {
        value: r.tag,
        textContent: `${r.tag}${suffix}`
      });
      if (release && r.tag === release.tag) {
        option.selected = true;
      }
      return option;
    })
  );

  const releaseBox = el("div", { className: "plugin-panel__release-box" }, [
    el("span", {
      className: "plugin-panel__version num",
      textContent: release ? shortVersion(release.tag) : "-"
    }),
    el("span", {
      className: "plugin-panel__date num",
      textContent: release ? formatDate(release.publishedAt) : ""
    }),
    releases.length > 1
      ? el("label", { className: "release-select-wrap" }, [
          el("span", { className: "release-select-label", textContent: "切换版本" }),
          selectEl
        ])
      : null
  ]);

  const top = el("div", { className: "plugin-panel__top" }, [
    el("div", {}, [
      el("div", { className: "plugin-panel__heading" }, [
        el("span", { className: `swatch swatch--${plugin.swatch}`, "aria-hidden": "true" }),
        el("h3", { className: "plugin-panel__name", textContent: plugin.name }),
        el("span", { className: "plugin-panel__tag", textContent: plugin.hostApp }),
        el("span", {
          className: "plugin-panel__tag",
          textContent: plugin.hostCompat.replace(/\s*·\s*/g, " / ")
        })
      ]),
      el("p", { className: "plugin-panel__summary", textContent: plugin.summary }),
      highlightsList
    ]),
    releaseBox
  ]);

  const tbody = el(
    "tbody",
    {},
    ((release && release.assets) || []).map((asset, index) => {
      const isPrimary = asset.kind === "dylib" || index === 0;
      return el("tr", {}, [
        el("td", {}, [
          el("span", {
            className: asset.kind === "dylib" ? "asset-kind asset-kind--dylib" : "asset-kind",
            textContent: asset.label
          })
        ]),
        el("td", { className: "asset-name", textContent: asset.name }),
        el("td", { className: "asset-env", textContent: asset.env }),
        el("td", { className: "asset-size num", textContent: formatBytes(asset.size) }),
        el("td", { className: "asset-actions" }, [
          el("a", {
            className: isPrimary ? "btn btn--primary btn--compact" : "btn btn--ink-outline btn--compact",
            href: asset.proxyUrl,
            textContent: "直链下载"
          }),
          el("a", {
            className: "asset-gh-link",
            href: asset.githubUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            textContent: "GitHub"
          })
        ])
      ]);
    })
  );

  const tableWrap = el("div", { className: "asset-table-wrap" }, [
    el("table", { className: "asset-table" }, [
      el("thead", {}, [
        el("tr", {}, [
          el("th", { textContent: "包类型" }),
          el("th", { textContent: "文件名" }),
          el("th", { textContent: "适用环境" }),
          el("th", { textContent: "大小" }),
          el("th", { textContent: "下载" })
        ])
      ]),
      tbody
    ])
  ]);

  const notesToggle = el("button", {
    className: "notes-toggle",
    type: "button",
    "aria-expanded": notesOpen ? "true" : "false",
    textContent: notesOpen ? "收起更新日志" : "查看更新日志",
    onClick: () => {
      state.openNotesByPlugin[plugin.id] = !notesOpen;
      renderPluginStack();
    }
  });

  const foot = el("div", { className: "plugin-panel__foot" }, [
    notesToggle,
    el("div", { className: "plugin-panel__repo-links" }, [
      release
        ? el("a", {
            href: release.htmlUrl,
            target: "_blank",
            rel: "noopener noreferrer",
            textContent: `Release ${release.tag}`
          })
        : null,
      el("a", {
        href: plugin.repoUrl,
        target: "_blank",
        rel: "noopener noreferrer",
        textContent: plugin.repo
      })
    ])
  ]);

  const notesBody = notesOpen
    ? el("div", {
        className: "release-notes",
        textContent: (release && release.body) || "该版本未附带详细更新日志，请前往 GitHub Release 页面查看。"
      })
    : null;

  return el(
    "article",
    {
      className: "plugin-panel",
      id: `plugin-${plugin.id}`,
      "data-plugin-id": plugin.id
    },
    [top, tableWrap, foot, notesBody]
  );
}

function renderPluginStack() {
  const stack = document.getElementById("plugin-stack");
  if (!stack || state.plugins.length === 0) return;

  const visible =
    state.filter === "all"
      ? state.plugins
      : state.plugins.filter((p) => p.id === state.filter);

  stack.replaceChildren(...visible.map((plugin) => renderPluginPanel(plugin)));
}

function bindFilterControls() {
  const filterGroup = document.getElementById("plugin-filter");
  if (!filterGroup) return;

  filterGroup.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-filter]");
    if (!btn) return;
    const nextFilter = btn.getAttribute("data-filter") || "all";
    state.filter = nextFilter;

    for (const item of filterGroup.querySelectorAll("button[data-filter]")) {
      item.setAttribute("aria-pressed", item === btn ? "true" : "false");
    }

    if (state.plugins.length > 0) {
      renderPluginStack();
    } else {
      const panels = document.querySelectorAll("#plugin-stack [data-plugin-id]");
      for (const panel of panels) {
        const id = panel.getAttribute("data-plugin-id");
        panel.hidden = nextFilter !== "all" && id !== nextFilter;
      }
    }
  });
}

async function syncReleases(forceRefresh = false) {
  const statusEl = document.getElementById("board-sync-status");
  const metaEl = document.getElementById("sync-meta");
  const refreshBtn = document.getElementById("refresh-btn");

  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.textContent = "同步中...";
  }

  try {
    const endpoint = forceRefresh ? "/api/releases?refresh=1" : "/api/releases";
    const res = await fetch(endpoint, { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data.plugins) || data.plugins.length === 0) {
      throw new Error("Empty plugin payload");
    }

    state.plugins = data.plugins;
    renderHeroBoard();
    renderPluginStack();

    const liveCount = data.plugins.filter((p) => p.source === "github").length;
    const syncTime = data.syncedAt ? formatDate(data.syncedAt) : "";
    if (statusEl) {
      statusEl.textContent = liveCount > 0 ? `已实时同步 (${syncTime})` : "当前使用本地快照";
    }
    if (metaEl) {
      metaEl.textContent =
        liveCount > 0
          ? `已从 GitHub Releases 实时同步 ${liveCount}/${data.plugins.length} 个仓库，安装包通过本站直链代理`
          : "当前展示内置最新快照，点击直链仍可通过本站代理下载";
    }
  } catch {
    if (statusEl) {
      statusEl.textContent = "展示内置最新快照";
    }
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.textContent = "刷新最新版本";
    }
  }
}

bindFilterControls();

const refreshBtn = document.getElementById("refresh-btn");
if (refreshBtn) {
  refreshBtn.addEventListener("click", () => syncReleases(true));
}

syncReleases(false);
