export function showFeedbackSuccess(code, isMine) {
  document.getElementById("feedback-success-message").textContent = isMine
    ? "已绑定到你的账号，可在我的反馈中查看后续进度。"
    : code ? `回执码 ${code}。请保存回执码，方便查询或绑定反馈。` : "感谢你的反馈！";
  document.getElementById("feedback-success-dialog").showModal();
}

export function initRewardDialogs() {
  const reward = document.getElementById("reward-dialog");
  const success = document.getElementById("feedback-success-dialog");
  const tabs = [...reward.querySelectorAll('[role="tab"]')];
  const canvas = document.getElementById("reward-alipay-code");
  const link = document.getElementById("reward-alipay-link");
  const copyStatus = document.getElementById("reward-copy-status");
  const copyFallback = document.getElementById("reward-copy-fallback");
  let qrRendered = false;

  async function selectTab(selected) {
    for (const tab of tabs) {
      tab.setAttribute("aria-selected", String(tab === selected));
      tab.tabIndex = tab === selected ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")).hidden = tab !== selected;
    }
    if (selected !== tabs[1] || qrRendered) return;
    try {
      const { default: QrCreator } = await import("./vendor/qr-creator.min.js");
      QrCreator.render({ text: link.href, size: 360, radius: 0, ecLevel: "M", fill: "#000000", background: "#ffffff" }, canvas);
      qrRendered = true;
    } catch {
      canvas.parentElement.hidden = true;
    }
  }

  for (const dialog of [reward, success]) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }
  for (const button of document.querySelectorAll("[data-reward-open]")) {
    button.addEventListener("click", () => {
      if (success.open) success.close();
      copyStatus.textContent = "";
      copyFallback.hidden = true;
      selectTab(tabs[0]);
      reward.showModal();
    });
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => selectTab(tab));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const selected = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[1] : tabs.find(other => other !== tab);
      selectTab(selected);
      selected.focus();
    });
  }
  document.getElementById("reward-copy-link").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(link.href);
      copyStatus.textContent = "已复制支付宝链接";
    } catch {
      copyFallback.value = link.href;
      copyFallback.hidden = false;
      copyFallback.focus();
      copyFallback.select();
      copyStatus.textContent = "请长按或使用键盘复制链接";
    }
  });
}
