export const FEEDBACK_STATUS_LABELS = Object.freeze({
  pending: "待确认",
  need_info: "待补充",
  confirmed: "已确认",
  in_progress: "开发中",
  ready_for_release: "待发布",
  completed: "已完成",
  rejected: "驳回",
  closed: "已关闭"
});

export const LEGACY_FEEDBACK_STATUSES = Object.freeze({
  planned: "confirmed",
  reproducing: "confirmed",
  needs_info: "need_info",
  testing: "in_progress",
  awaiting_release: "ready_for_release",
  declined: "rejected",
  duplicate: "closed",
  not_reproduced: "closed",
  "待审核": "pending",
  "待补充资料": "need_info",
  "已采纳 · 计划开发": "confirmed",
  "排查复现中": "confirmed",
  "验证中": "in_progress",
  "已修复 / 已上线": "completed",
  "已修复": "completed",
  "已上线": "completed",
  "不予开发": "rejected",
  "重复反馈": "closed",
  "暂未复现": "closed"
});

export const ATTACHMENT_RETENTION_DAYS = 10;
export const ATTACHMENT_RETENTION_MS = ATTACHMENT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const ATTACHMENTS_EXPIRED_MESSAGE = `附件已超过 ${ATTACHMENT_RETENTION_DAYS} 天并自动清理`;
