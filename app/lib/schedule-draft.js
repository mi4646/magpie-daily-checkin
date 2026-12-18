// Draft validation and preview text for the schedule dialog. Pure helpers so
// the wording can be tested without a DOM.
export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function timeToMinutes(value) {
  const match = TIME_RE.exec(String(value ?? "").trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function minutesToTime(minutes) {
  const value = ((Math.round(Number(minutes)) % 1440) + 1440) % 1440
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`
}

export function shiftTime(value, deltaMinutes) {
  const minutes = timeToMinutes(value)
  return minutesToTime((minutes ?? 0) + Number(deltaMinutes || 0))
}

export function beijingClock(timestamp) {
  const numeric = Number(timestamp)
  if (!Number.isFinite(numeric) || numeric <= 0) return ""
  const d = new Date(numeric + BEIJING_OFFSET_MS)
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`
}

export function validateScheduleDraft(draft) {
  if (draft.mode === "fixed") {
    if (timeToMinutes(draft.fixedTime) === null) return { field: "fixed-time", message: "请填写时间" }
    return null
  }
  const start = timeToMinutes(draft.windowStart)
  const end = timeToMinutes(draft.windowEnd)
  if (start === null) return { field: "window-start", message: "请填写开始时间" }
  if (end === null) return { field: "window-end", message: "请填写结束时间" }
  if (start >= end) return { field: "window-end", message: "结束时间需晚于开始时间" }
  return null
}

export function scheduleDraftPreview(draft, { nowMs = Date.now(), auto = null, todayDate = "" } = {}) {
  if (!draft.enabled) return "保存后 · 自动签到已关闭"
  const error = validateScheduleDraft(draft)
  if (error) return `保存后 · ${error.message}`
  const beijing = new Date(nowMs + BEIJING_OFFSET_MS)
  const nowMinutes = beijing.getUTCHours() * 60 + beijing.getUTCMinutes()
  const modeText = draft.mode === "fixed" ? draft.fixedTime : `${draft.windowStart}–${draft.windowEnd} 之间随机`
  if (auto?.day && todayDate && auto.day === todayDate) {
    const tomorrow = new Date(nowMs + BEIJING_OFFSET_MS + 24 * 60 * 60 * 1000)
    return `保存后 · 明天 ${tomorrow.getUTCMonth() + 1}月${tomorrow.getUTCDate()}日 · ${modeText}`
  }
  if (draft.mode === "fixed") {
    return timeToMinutes(draft.fixedTime) >= nowMinutes
      ? `保存后 · 今天 ${draft.fixedTime} 执行`
      : "保存后 · 今天 · 保存后补跑"
  }
  if (nowMinutes >= timeToMinutes(draft.windowEnd)) return "保存后 · 今天 · 保存后补跑"
  return `保存后 · 今天在 ${draft.windowStart}–${draft.windowEnd} 之间随机`
}
