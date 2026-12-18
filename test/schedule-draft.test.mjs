import test from "node:test"
import assert from "node:assert/strict"
import {
  beijingClock,
  scheduleDraftPreview,
  shiftTime,
  validateScheduleDraft,
} from "../app/lib/schedule-draft.js"

const fixed = (fixedTime, extra = {}) => ({ enabled: true, mode: "fixed", fixedTime, windowStart: "08:00", windowEnd: "10:00", ...extra })
const random = (windowStart, windowEnd, extra = {}) => ({ enabled: true, mode: "random", fixedTime: "08:00", windowStart, windowEnd, ...extra })

test("draft validation points at the offending field", () => {
  assert.equal(validateScheduleDraft(fixed("07:30")), null)
  assert.equal(validateScheduleDraft(fixed("25:00")).field, "fixed-time")
  assert.equal(validateScheduleDraft(random("", "10:00")).field, "window-start")
  assert.equal(validateScheduleDraft(random("08:00", "")).field, "window-end")
  const order = validateScheduleDraft(random("10:00", "09:00"))
  assert.equal(order.field, "window-end")
  assert.match(order.message, /结束时间/)
  assert.equal(validateScheduleDraft(random("09:00", "09:00")).field, "window-end")
})

test("draft preview covers disabled, already ran today, fixed and random", () => {
  const at = Date.parse("2026-12-18T02:20:00Z")
  assert.equal(
    scheduleDraftPreview(fixed("07:30", { enabled: false }), { nowMs: at }),
    "保存后 · 自动签到已关闭",
  )
  assert.equal(
    scheduleDraftPreview(fixed("07:30"), { nowMs: at, auto: { day: "2026-12-18" }, todayDate: "2026-12-18" }),
    "保存后 · 明天 12月19日 · 07:30",
  )
  assert.equal(
    scheduleDraftPreview(random("08:00", "10:00"), {
      nowMs: at,
      auto: { day: "2026-12-18" },
      todayDate: "2026-12-18",
    }),
    "保存后 · 明天 12月19日 · 08:00–10:00 之间随机",
  )
  assert.equal(scheduleDraftPreview(fixed("10:30"), { nowMs: at }), "保存后 · 今天 10:30 执行")
  assert.equal(scheduleDraftPreview(fixed("07:30"), { nowMs: at }), "保存后 · 今天 · 保存后补跑")
  assert.equal(
    scheduleDraftPreview(random("08:00", "10:00"), {
      nowMs: Date.parse("2026-12-18T01:00:00Z"),
      auto: { day: "2026-12-17" },
      todayDate: "2026-12-18",
    }),
    "保存后 · 今天在 08:00–10:00 之间随机",
  )
  assert.equal(scheduleDraftPreview(random("08:00", "10:00"), { nowMs: at }), "保存后 · 今天 · 保存后补跑")
  assert.match(scheduleDraftPreview(random("10:00", "09:00"), { nowMs: at }), /结束时间需晚于开始时间/)
})

test("stepper shifts wrap across midnight and Beijing clock formats timestamps", () => {
  assert.equal(shiftTime("07:55", 5), "08:00")
  assert.equal(shiftTime("00:00", -60), "23:00")
  assert.equal(shiftTime("", 30), "00:30")
  assert.equal(beijingClock(Date.parse("2026-12-18T01:39:36Z")), "09:39")
  assert.equal(beijingClock(0), "")
})
