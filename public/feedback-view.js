const timeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

export function feedbackTime(iso) {
  if (!iso) return "时间未知";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? timeFormatter.format(date) : "时间未知";
}

export function localDeadline(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return Number.isFinite(local.getTime()) ? local.toISOString().slice(0, 16) : "";
}

export async function loadFeedback(url, request = fetch) {
  // Retry only this read, never a login, submission or review.
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await request(url, {
        cache: "no-store", credentials: "same-origin", headers: { accept: "application/json" }
      });
      if (response.ok) {
        const data = await response.json();
        if (!Array.isArray(data?.items)) throw new Error();
        return data;
      }
    } catch {
      if (!attempt) continue;
      throw new Error(response ? "反馈接口返回的数据不完整" : "网络连接失败，请检查网络");
    }
    if (!attempt && response.status >= 500) continue;
    throw new Error(`反馈接口请求失败（HTTP ${response.status}）`);
  }
}
