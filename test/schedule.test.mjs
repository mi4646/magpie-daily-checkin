import test from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_SCHEDULE,
  beijingParts,
  describeSchedule,
  ensureToday,
  formatTime,
  normalizeCheckinState,
  normalizeSchedule,
  pickPlanMinutes,
  planForDay,
} from "../lib/schedule.mjs"

const at = (utc) => Date.parse(utc)

test("beijing date and minutes handle the UTC+8 boundary", () => {
  assert.deepEqual(beijingParts(at("2026-12-17T00:00:00Z")), {
    date: "2026-12-17",
    month: 12,
    day: 17,
    minutes: 480,
  })
  assert.equal(beijingParts(at("2026-12-16T16:00:00Z")).date, "2026-12-17")
  assert.equal(beijingParts(at("2026-12-16T15:59:00Z")).date, "2026-12-16")
  assert.equal(formatTime(480), "08:00")
  assert.equal(formatTime(0), "00:00")
})

test("schedule defaults are enabled and random 08:00-10:00", () => {
  assert.deepEqual(normalizeSchedule(undefined), DEFAULT_SCHEDULE)
  assert.equal(normalizeSchedule({ enabled: false }).enabled, false)
  assert.equal(normalizeSchedule({ mode: "fixed", fixedTime: "07:30" }).mode, "fixed")
  assert.throws(() => normalizeSchedule({ windowStart: "10:00", windowEnd: "08:00" }), /结束时间/)
})

test("random window plan picks a minute inside the window and fixed mode uses fixedTime", () => {
  const random = normalizeSchedule({ mode: "random", windowStart: "08:00", windowEnd: "10:00" })
  assert.equal(pickPlanMinutes(random, () => 0), 480)
  assert.equal(pickPlanMinutes(random, () => 0.5), 540)
  assert.equal(pickPlanMinutes(random, () => 0.999999), 599)
  const fixed = normalizeSchedule({ mode: "fixed", fixedTime: "07:30" })
  assert.equal(pickPlanMinutes(fixed, () => 0.9), 450)
  assert.deepEqual(planForDay(fixed, "2026-12-17"), { day: "2026-12-17", minutes: 450, time: "07:30" })
})

test("ensureToday resets results, plan and auto state on a new Beijing day", () => {
  const schedule = normalizeSchedule(DEFAULT_SCHEDULE)
  const state = normalizeCheckinState({
    day: "2026-12-16",
    results: { a: { state: "done" } },
    plan: { day: "2026-12-16", minutes: 500 },
    auto: { day: "2026-12-16", startedAt: 1, finishedAt: 2 },
  })
  ensureToday(state, schedule, at("2026-12-17T00:10:00Z"), () => 0.25)
  assert.equal(state.day, "2026-12-17")
  assert.deepEqual(state.results, {})
  assert.equal(state.auto, null)
  assert.equal(state.plan.day, "2026-12-17")
  assert.equal(state.plan.minutes, 510)
})

test("describeSchedule covers disabled, before plan, catch-up and finished states", () => {
  const schedule = normalizeSchedule(DEFAULT_SCHEDULE)
  const disabled = describeSchedule(normalizeSchedule({ enabled: false }), { plan: null }, at("2026-12-17T00:00:00Z"))
  assert.match(disabled.heroSubline, /自动签到已关闭/)

  const before = describeSchedule(
    schedule,
    { day: "2026-12-17", plan: { day: "2026-12-17", minutes: 540 }, auto: null },
    at("2026-12-17T00:30:00Z"),
  )
  assert.match(before.heroSubline, /08:00–10:00/)
  assert.match(before.nextRunText, /^今天/)

  const catchup = describeSchedule(
    schedule,
    { day: "2026-12-17", plan: { day: "2026-12-17", minutes: 500 }, auto: null },
    at("2026-12-17T02:30:00Z"),
  )
  assert.match(catchup.heroSubline, /补跑/)
  assert.match(catchup.nextRunText, /补跑/)

  const finished = describeSchedule(
    schedule,
    { day: "2026-12-17", plan: { day: "2026-12-17", minutes: 500 }, auto: { day: "2026-12-17", startedAt: 1, finishedAt: at("2026-12-17T00:26:00Z") } },
    at("2026-12-17T03:00:00Z"),
  )
  assert.match(finished.heroSubline, /自动签到已于 08:26 执行/)
  assert.match(finished.nextRunText, /^明天 /)
})
