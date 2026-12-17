export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000

export const DEFAULT_SCHEDULE = Object.freeze({
  enabled: true,
  mode: "random",
  fixedTime: "08:00",
  windowStart: "08:00",
  windowEnd: "10:00",
})

export const MAX_RETRIES = 2

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

export function beijingParts(nowMs = Date.now()) {
  const d = new Date(nowMs + BEIJING_OFFSET_MS)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth() + 1
  const day = d.getUTCDate()
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes()
  return {
    date: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    month,
    day,
    minutes,
  }
}

export function beijingDate(nowMs = Date.now()) {
  return beijingParts(nowMs).date
}

export function beijingMinutes(nowMs = Date.now()) {
  return beijingParts(nowMs).minutes
}

export function parseTime(value) {
  const match = TIME_RE.exec(String(value ?? "").trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function formatTime(minutes) {
  const value = ((Math.round(Number(minutes)) % 1440) + 1440) % 1440
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`
}

export function normalizeSchedule(input) {
  const raw = input && typeof input === "object" ? input : {}
  const mode = raw.mode === "fixed" ? "fixed" : "random"
  const fixedTime = parseTime(raw.fixedTime) === null ? DEFAULT_SCHEDULE.fixedTime : String(raw.fixedTime).trim()
  const windowStart =
    parseTime(raw.windowStart) === null ? DEFAULT_SCHEDULE.windowStart : String(raw.windowStart).trim()
  const windowEnd = parseTime(raw.windowEnd) === null ? DEFAULT_SCHEDULE.windowEnd : String(raw.windowEnd).trim()
  if (parseTime(windowStart) >= parseTime(windowEnd)) {
    throw new Error("随机时段的结束时间必须晚于开始时间")
  }
  return { enabled: raw.enabled !== false, mode, fixedTime, windowStart, windowEnd }
}

export function pickPlanMinutes(schedule, random = Math.random) {
  if (schedule.mode === "fixed") return parseTime(schedule.fixedTime)
  const start = parseTime(schedule.windowStart)
  const end = parseTime(schedule.windowEnd)
  const r = Math.min(Math.max(Number(random()) || 0, 0), 0.999999)
  return start + Math.floor(r * (end - start))
}

export function planForDay(schedule, date, random = Math.random) {
  const minutes = pickPlanMinutes(schedule, random)
  return { day: date, minutes, time: formatTime(minutes) }
}

export function createEmptyCheckinState() {
  return { version: 1, day: "", results: {}, plan: null, auto: null }
}

export function normalizeCheckinState(raw) {
  const base = createEmptyCheckinState()
  if (!raw || typeof raw !== "object") return base
  const state = {
    version: 1,
    day: typeof raw.day === "string" ? raw.day : "",
    results: raw.results && typeof raw.results === "object" && !Array.isArray(raw.results) ? raw.results : {},
    plan: null,
    auto: null,
  }
  if (raw.plan && typeof raw.plan === "object" && typeof raw.plan.day === "string" && Number.isFinite(raw.plan.minutes)) {
    state.plan = { day: raw.plan.day, minutes: raw.plan.minutes, time: formatTime(raw.plan.minutes) }
  }
  if (raw.auto && typeof raw.auto === "object" && typeof raw.auto.day === "string") {
    state.auto = {
      day: raw.auto.day,
      startedAt: Number(raw.auto.startedAt) || 0,
      finishedAt: Number(raw.auto.finishedAt) || 0,
    }
  }
  return state
}

export function ensureToday(state, schedule, nowMs, random = Math.random) {
  const date = beijingDate(nowMs)
  if (state.day !== date) {
    state.day = date
    state.results = {}
    state.plan = null
    state.auto = null
  }
  if (schedule && (!state.plan || state.plan.day !== date)) {
    state.plan = planForDay(schedule, date, random)
  }
  return state
}

export function windowLabel(schedule) {
  return schedule.mode === "fixed" ? schedule.fixedTime : `${schedule.windowStart}–${schedule.windowEnd}`
}

function dateLabel(parts) {
  return `${parts.month}月${parts.day}日`
}

export function describeSchedule(schedule, state, nowMs = Date.now()) {
  const today = beijingParts(nowMs)
  const md = `${String(today.month).padStart(2, "0")}.${String(today.day).padStart(2, "0")}`
  const label = windowLabel(schedule)
  const autoToday = state?.auto?.day === today.date
  const modeText = schedule.mode === "fixed" ? schedule.fixedTime : `${schedule.windowStart}–${schedule.windowEnd} 之间随机`
  const tomorrow = beijingParts(nowMs + 24 * 60 * 60 * 1000)

  if (!schedule.enabled) {
    return {
      scheduleShort: "自动签到已关闭",
      heroEyebrow: `今天 · ${md} · 自动签到已关闭`,
      heroSubline: "自动签到已关闭 · 可在设置中开启",
      nextRunText: "自动签到已关闭",
    }
  }

  if (autoToday) {
    const at = formatTime(beijingMinutes(state.auto.finishedAt || state.auto.startedAt || nowMs))
    return {
      scheduleShort: `自动签到 ${label}`,
      heroEyebrow: `今天 · ${md} · 自动签到已开启`,
      heroSubline: `自动签到已于 ${at} 执行 · 明天 ${modeText}`,
      nextRunText: `明天 ${dateLabel(tomorrow)} · ${modeText}`,
    }
  }

  const planMinutes = state?.plan?.day === today.date ? state.plan.minutes : null
  if (planMinutes !== null && today.minutes >= planMinutes) {
    return {
      scheduleShort: `自动签到 ${label}`,
      heroEyebrow: `今天 · ${md} · 自动签到已开启`,
      heroSubline: `自动签到将在启动后补跑 · ${modeText}`,
      nextRunText: "今天 · 启动或打开页面时补跑",
    }
  }
  return {
    scheduleShort: `自动签到 ${label}`,
    heroEyebrow: `今天 · ${md} · 自动签到已开启`,
    heroSubline: `自动签到将在 ${modeText} 执行`,
    nextRunText: `今天 · ${modeText}`,
  }
}
