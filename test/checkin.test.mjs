import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCheckinManager } from "../lib/checkin.mjs"
import {
  checkinPaths,
  loadCheckinState,
  loadCredentials,
  saveCredentials,
} from "../lib/checkin-store.mjs"

const BEIJING_0805 = Date.parse("2026-12-17T00:05:00Z")
const BEIJING_0759 = Date.parse("2026-12-16T23:59:00Z")

const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })

const statusOk = (extra = {}) =>
  jsonResponse({
    success: true,
    data: {
      checkin_enabled: true,
      turnstile_check: false,
      quota_display_type: "USD",
      quota_per_unit: 500000,
      system_name: "Site A",
      ...extra,
    },
  })

const link = (id, url, extra = {}) => ({
  id,
  name: id,
  url,
  group: "G",
  note: "",
  enabled: true,
  checkinMode: "auto",
  ...extra,
})

function makeFetch(handler) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase()
    const parsed = new URL(url)
    calls.push({ url, method, path: parsed.pathname, headers: init.headers || {}, body: init.body })
    return handler({ url, method, path: parsed.pathname, headers: init.headers || {}, body: init.body })
  }
  fetch.calls = calls
  return fetch
}

test("probe snapshot classifies New API, unsupported, unreachable, off and excluded links", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-probe-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ url }) => {
    if (url.includes("//a.test/")) return statusOk()
    if (url.includes("//b.test/")) return jsonResponse({ success: true, data: { title: "Other" } })
    if (url.includes("//c.test/")) return new Response("down", { status: 530 })
    if (url.includes("//f.test/")) return statusOk()
    throw new Error("unexpected URL " + url)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => BEIJING_0805,
    random: () => 0.25,
    sleepImpl: async () => {},
  })
  const links = [
    link("a", "https://a.test/"),
    link("b", "https://b.test/"),
    link("c", "https://c.test/"),
    link("d", "https://d.test/", { checkinMode: "off" }),
    link("e", "https://emrank.tech/"),
    link("f", "https://f.test/", { enabled: false }),
  ]
  const before = await manager.snapshot(links)
  assert.equal(before.settings.enabled, true)
  assert.equal(before.settings.mode, "random")
  assert.deepEqual(before.probes, {})
  assert.match(before.description.heroSubline, /08:00–10:00/)
  assert.equal(before.credentials.a, null)

  const after = await manager.probeLinks(links)
  assert.equal(after.probes.a.status, "supported")
  assert.equal(after.probes.a.adapter, "new-api")
  assert.equal(after.probes.a.meta, undefined)
  assert.equal(after.probes.b.status, "unsupported")
  assert.equal(after.probes.b.label, "不支持接口签到")
  assert.equal(after.probes.c.status, "unreachable")
  assert.equal(after.probes.c.label, "不可达")
  assert.equal(after.probes.d.status, "off")
  assert.equal(after.probes.e.status, "excluded")
  assert.equal(after.probes.e.label, "由 EMRank 插件签到")
  assert.equal(after.probes.f, undefined)
  assert.equal(fetch.calls.some((call) => call.url.includes("//f.test/")), false)

  const explicit = await manager.probeLinks(links, { ids: ["f"] })
  assert.equal(explicit.probes.f.status, "supported")

  const statusCalls = fetch.calls.length
  await manager.probeLinks(links)
  assert.equal(fetch.calls.length, statusCalls)
  await manager.probeLinks(links, { ids: ["b"], force: true })
  assert.equal(fetch.calls.length, statusCalls + 2)
  assert.equal(await manager.openUrlFor(links[0]), "https://a.test/")
})

test("syncManual upgrades a manual result after web check-in and openUrlFor uses the check-in page", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-sync-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let webCheckedIn = false
  let posts = 0
  const fetch = makeFetch(({ path, method }) => {
    if (path === "/api/status") return statusOk({ turnstile_check: true })
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({
        success: true,
        data: {
          enabled: true,
          stats: {
            checked_in_today: webCheckedIn,
            records: webCheckedIn ? [{ checkin_date: "2026-12-17", quota_awarded: 250000 }] : [],
          },
        },
      })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      posts += 1
      return jsonResponse({ success: false, message: "Turnstile token is empty" })
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: BEIJING_0805 + 3_600_000,
    cookies: [],
    savedAt: BEIJING_0805,
  })
  const run = await manager.runCheckin(links, ["a"])
  assert.equal(run.results.a.state, "manual")
  assert.equal(posts, 1)
  assert.equal(await manager.openUrlFor(links[0]), "https://a.test/profile")

  const stillManual = await manager.syncManual(links)
  assert.equal(stillManual.results.a.state, "manual")
  assert.equal(posts, 1)

  const callsBeforeDisabled = fetch.calls.length
  const disabled = await manager.syncManual([{ ...links[0], enabled: false }])
  assert.equal(disabled.results.a.state, "manual")
  assert.equal(fetch.calls.length, callsBeforeDisabled)

  webCheckedIn = true
  const synced = await manager.syncManual(links)
  assert.equal(synced.results.a.state, "done")
  assert.equal(synced.results.a.reward, "$0.50")
  assert.equal(posts, 1)
  assert.equal((await loadCheckinState(dir)).results.a.state, "done")
})

test("manual run stores today's result and credential file is private and never returned", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-run-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ method, path }) => {
    if (path === "/api/status") return statusOk()
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      return jsonResponse({ success: true, data: { quota_awarded: 250000 } })
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => BEIJING_0805,
    random: () => 0,
    sleepImpl: async () => {},
  })
  const links = [
    link("a", "https://a.test/"),
    link("b", "https://b.test/", { checkinMode: "off" }),
  ]
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "access-abc",
    accessExpiresAt: BEIJING_0805 + 365 * 24 * 3600_000,
    cookies: [],
    savedAt: BEIJING_0805,
  })
  const { results, snapshot } = await manager.runCheckin(links, ["a"])
  assert.equal(results.a.state, "claimed")
  assert.equal(results.a.reward, "$0.50")
  assert.equal(snapshot.results.a.state, "claimed")
  assert.ok(snapshot.credentials.a)
  assert.equal(JSON.stringify(snapshot).includes("access-abc"), false)
  assert.equal(JSON.stringify(snapshot).includes("cookies"), false)

  const paths = checkinPaths(dir)
  assert.equal((await stat(paths.credentials)).mode & 0o777, 0o600)
  assert.equal((await stat(paths.state)).mode & 0o777, 0o600)
  const state = await loadCheckinState(dir)
  assert.equal(state.results.a.state, "claimed")
  assert.equal(state.day, "2026-12-17")
})

test("manual run marks a missing credential as need_login without calling check-in", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-nocred-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ path }) => {
    if (path === "/api/status") return statusOk()
    throw new Error("unexpected " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  const { results } = await manager.runCheckin(links, ["a"])
  assert.equal(results.a.state, "need_login")
  assert.equal(results.a.expired, false)
  assert.equal(fetch.calls.filter((call) => call.path === "/api/user/checkin").length, 0)
})

test("auto check-in waits for the plan time, catches up once, and does not rerun the same day", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-auto-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let now = BEIJING_0759
  let posts = 0
  const fetch = makeFetch(({ method, path }) => {
    if (path === "/api/status") return statusOk()
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      posts += 1
      return jsonResponse({ success: true, data: { quota_awarded: 250000 } })
    }
    throw new Error("unexpected " + method + " " + path)
  })
  await saveCredentials(dir, {
    credentials: {
      "https://a.test": {
        adapter: "new-api",
        mode: "session",
        accessToken: "access-abc",
        accessExpiresAt: BEIJING_0805 + 365 * 24 * 3600_000,
        cookies: [],
        savedAt: BEIJING_0805,
      },
    },
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => now,
    random: () => 0,
    sleepImpl: async () => {},
    autoGapMs: () => 0,
    retryDelayMs: () => 60_000,
  })
  const links = [link("a", "https://a.test/"), link("b", "https://b.test/", { checkinMode: "off" })]
  const early = await manager.autoTick(links)
  assert.equal(early.ran, false)
  assert.equal(posts, 0)

  now = BEIJING_0805
  const due = await manager.autoTick(links)
  assert.equal(due.ran, true)
  assert.equal(due.kind, "auto")
  assert.equal(posts, 1)
  const state = await loadCheckinState(dir)
  assert.equal(state.auto.day, "2026-12-17")
  assert.equal(state.results.a.state, "claimed")
  assert.equal(state.results.b, undefined)

  const again = await manager.autoTick(links)
  assert.equal(again.ran, false)
  assert.equal(posts, 1)

  const snapshot = await manager.snapshot(links)
  assert.match(snapshot.description.heroSubline, /自动签到已于 08:05 执行/)
})

test("auto check-in catches up after the planned time and retries transient failures at most twice", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-retry-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let now = Date.parse("2026-12-17T02:30:00Z")
  let posts = 0
  const fetch = makeFetch(({ method, path }) => {
    if (path === "/api/status") return statusOk()
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      posts += 1
      return new Response("busy", { status: 429 })
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    now: () => now,
    random: () => 0.5,
    sleepImpl: async () => {},
    autoGapMs: () => 0,
    retryDelayMs: () => 60_000,
  })
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "access-abc",
    accessExpiresAt: Date.parse("2028-01-01T00:00:00Z"),
    cookies: [],
    savedAt: now,
  })
  const links = [link("a", "https://a.test/")]
  const planned = await manager.snapshot(links)
  assert.match(planned.description.heroSubline, /补跑/)
  const first = await manager.autoTick(links)
  assert.equal(first.ran, true)
  let state = await loadCheckinState(dir)
  assert.equal(state.results.a.retryCount, 1)
  assert.equal(state.results.a.nextRetryAt, now + 60_000)
  assert.match(state.results.a.message, /稍后自动重试（1\/2）/)

  now += 60_000
  await manager.autoTick(links)
  state = await loadCheckinState(dir)
  assert.equal(state.results.a.retryCount, 2)
  assert.equal(state.results.a.nextRetryAt, now + 60_000)
  assert.match(state.results.a.message, /稍后自动重试（2\/2）/)

  now += 60_000
  await manager.autoTick(links)
  state = await loadCheckinState(dir)
  assert.equal(state.results.a.retryCount, 2)
  assert.equal(state.results.a.nextRetryAt, undefined)
  assert.match(state.results.a.message, /重试次数已用完/)
  assert.equal(posts, 3)

  now += 300_000
  const later = await manager.autoTick(links)
  assert.equal(later.ran, false)
  assert.equal(posts, 3)
})

test("login captures a browser session, saves the credential, and clears need_login", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-login-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ url, method, path }) => {
    if (path === "/api/status") return statusOk()
    if (path === "/api/user/auth/refresh" && method === "POST") {
      return jsonResponse(
        { success: true, data: { access_token: "access-xyz", access_expires_at: 1800000000 } },
        200,
        { "set-cookie": "new_api_refresh=rotated-login; Path=/api/user/auth; HttpOnly; Secure" },
      )
    }
    throw new Error("unexpected " + method + " " + path)
  })
  let capturedOptions = null
  const browserLogin = async (opts) => {
    capturedOptions = opts
    return {
      loginUrl: opts.loginUrl,
      profileDir: "/tmp/profile",
      promise: (async () => {
        const result = await opts.verify({
          cookies: [
            { name: "new_api_refresh", value: "browser-cookie", domain: "a.test", path: "/api/user/auth" },
          ],
          localStorage: {},
        })
        if (!result.ok) throw new Error("verify failed")
        return { credential: result.credential }
      })(),
      abort: async () => {},
    }
  }
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    browserLogin,
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  await manager.runCheckin(links, ["a"])
  assert.equal((await manager.snapshot(links)).results.a.state, "need_login")

  const result = await manager.startLogin(links[0])
  assert.equal(result.ok, true)
  assert.equal(capturedOptions.loginUrl, "https://a.test/login")
  const data = await loadCredentials(dir)
  assert.equal(data.credentials["https://a.test"].mode, "session")
  assert.equal(data.credentials["https://a.test"].accessToken, "access-xyz")
  assert.equal(
    data.credentials["https://a.test"].cookies.find((cookie) => cookie.name === "new_api_refresh").value,
    "rotated-login",
  )
  const snapshot = await manager.snapshot(links)
  assert.equal(snapshot.results.a, undefined)
  assert.ok(snapshot.credentials.a)
  assert.equal(JSON.stringify(snapshot).includes("rotated-login"), false)
})

test("Turnstile browser automation upgrades manual results and syncs the browser session", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-browser-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let webDone = false
  let automationCalls = 0
  let automationOpts = null
  let seenCookies = null
  const fetch = makeFetch(({ path, method }) => {
    if (path === "/api/status") return statusOk({ turnstile_check: true })
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({
        success: true,
        data: {
          enabled: true,
          stats: {
            checked_in_today: webDone,
            records: webDone ? [{ checkin_date: "2026-12-17", quota_awarded: 250000 }] : [],
          },
        },
      })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      return jsonResponse({ success: false, message: "Turnstile token is empty" })
    }
    if (path === "/api/user/auth/refresh" && method === "POST") {
      return jsonResponse(
        { success: true, data: { access_token: "fresh-token", access_expires_at: 1800000000 } },
        200,
        { "set-cookie": "new_api_refresh=rotated-browser; Path=/api/user/auth; HttpOnly; Secure" },
      )
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    browserCheckin: async (opts) => {
      automationCalls += 1
      automationOpts = opts
      seenCookies = await opts.getCookies()
      webDone = true
      const status = await opts.checkStatus()
      return {
        result: status,
        sawReady: true,
        clicked: true,
        reason: "",
        executable: "C:\\Edge\\msedge.exe",
        profileDir: "/tmp/auto-profile",
        cookies: [{ name: "new_api_refresh", value: "browser-cookie", domain: "a.test", path: "/api/user/auth" }],
      }
    },
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  assert.equal((await manager.snapshot(links)).turnstileAuto, false)
  const settings = await manager.saveSettings(links, {
    enabled: true,
    mode: "fixed",
    fixedTime: "08:00",
    windowStart: "08:00",
    windowEnd: "10:00",
    turnstileAuto: true,
  })
  assert.equal(settings.turnstileAuto, true)
  assert.equal(JSON.parse(await readFile(checkinPaths(dir).settings, "utf8")).turnstileAuto, true)
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: BEIJING_0805 + 3_600_000,
    cookies: [{ name: "new_api_refresh", value: "stored-cookie", domain: "a.test", path: "/api/user/auth" }],
    savedAt: BEIJING_0805,
  })

  const run = await manager.runCheckin(links, ["a"])
  assert.equal(automationCalls, 1)
  assert.equal(automationOpts.extensionDir, join(dir, "extension"))
  assert.equal(automationOpts.dataDir, dir)
  assert.equal(seenCookies.some((cookie) => cookie.value === "stored-cookie"), true)
  const refreshCall = fetch.calls.find((call) => call.path === "/api/user/auth/refresh")
  assert.match(refreshCall.headers.Cookie, /new_api_refresh=browser-cookie/)
  assert.equal(run.results.a.state, "done")
  assert.equal(run.results.a.reward, "$0.50")
  assert.equal((await loadCheckinState(dir)).results.a.state, "done")
  const credential = (await loadCredentials(dir)).credentials["https://a.test"]
  assert.equal(credential.accessToken, "fresh-token")
  assert.equal(
    credential.cookies.find((cookie) => cookie.name === "new_api_refresh").value,
    "rotated-browser",
  )
})

test("Turnstile browser automation falls back to a manual result when no extension responds", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-browser-fallback-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ path, method }) => {
    if (path === "/api/status") return statusOk({ turnstile_check: true })
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({ success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      return jsonResponse({ success: false, message: "Turnstile token is empty" })
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    browserCheckin: async () => ({ result: null, sawReady: false, reason: "未检测到浏览器扩展响应" }),
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  await manager.saveSettings(links, {
    enabled: true,
    mode: "fixed",
    fixedTime: "08:00",
    windowStart: "08:00",
    windowEnd: "10:00",
    turnstileAuto: true,
  })
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: BEIJING_0805 + 3_600_000,
    cookies: [],
    savedAt: BEIJING_0805,
  })
  const run = await manager.runCheckin(links, ["a"])
  assert.equal(run.results.a.state, "manual")
})

test("Turnstile browser automation keeps a rotated session when no button appears", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-browser-timeout-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetch = makeFetch(({ path, method }) => {
    if (path === "/api/status") return statusOk({ turnstile_check: true })
    if (path === "/api/user/checkin" && method === "GET") {
      return jsonResponse({ success: true, data: { enabled: true, stats: { checked_in_today: false, records: [] } } })
    }
    if (path === "/api/user/checkin" && method === "POST") {
      return jsonResponse({ success: false, message: "Turnstile token is empty" })
    }
    if (path === "/api/user/auth/refresh" && method === "POST") {
      return jsonResponse(
        { success: true, data: { access_token: "fresh-timeout-token", access_expires_at: 1800000000 } },
        200,
        { "set-cookie": "new_api_refresh=rerotated-browser; Path=/api/user/auth; HttpOnly; Secure" },
      )
    }
    throw new Error("unexpected " + method + " " + path)
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: fetch,
    browserCheckin: async () => ({
      result: null,
      sawReady: true,
      reason: "等待页面签到按钮超时",
      cookies: [{ name: "new_api_refresh", value: "browser-rotated", domain: "a.test", path: "/api/user/auth" }],
    }),
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const links = [link("a", "https://a.test/")]
  await manager.saveSettings(links, {
    enabled: true,
    mode: "fixed",
    fixedTime: "08:00",
    windowStart: "08:00",
    windowEnd: "10:00",
    turnstileAuto: true,
  })
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: BEIJING_0805 + 3_600_000,
    cookies: [{ name: "new_api_refresh", value: "stored-cookie", domain: "a.test", path: "/api/user/auth" }],
    savedAt: BEIJING_0805,
  })
  const run = await manager.runCheckin(links, ["a"])
  assert.equal(run.results.a.state, "manual")
  const refreshCall = fetch.calls.find((call) => call.path === "/api/user/auth/refresh")
  assert.match(refreshCall.headers.Cookie, /new_api_refresh=browser-rotated/)
  const credential = (await loadCredentials(dir)).credentials["https://a.test"]
  assert.equal(credential.accessToken, "fresh-timeout-token")
  assert.equal(
    credential.cookies.find((cookie) => cookie.name === "new_api_refresh").value,
    "rerotated-browser",
  )
})

test("settings validation resets the plan and pruneLinks removes orphaned credentials and results", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-settings-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: async () => statusOk(),
    now: () => BEIJING_0805,
    random: () => 0,
    sleepImpl: async () => {},
  })
  const a = link("a", "https://a.test/")
  const b = link("b", "https://b.test/")
  await manager.probeLinks([a, b])
  const snapshot = await manager.saveSettings([a, b], {
    enabled: true,
    mode: "fixed",
    fixedTime: "07:30",
    windowStart: "08:00",
    windowEnd: "10:00",
  })
  assert.equal(snapshot.settings.mode, "fixed")
  assert.equal(snapshot.settings.fixedTime, "07:30")
  const settingsFile = checkinPaths(dir).settings
  assert.equal((await stat(settingsFile)).mode & 0o777, 0o600)
  const saved = JSON.parse(await readFile(settingsFile, "utf8"))
  assert.equal(saved.schedule.mode, "fixed")
  await assert.rejects(
    () => manager.saveSettings([a, b], { mode: "random", windowStart: "10:00", windowEnd: "08:00" }),
    /结束时间/,
  )

  await manager.writeCredentials("https://a.test", { mode: "session", cookies: [] })
  await manager.writeCredentials("https://b.test", { mode: "session", cookies: [] })
  await manager.writeCredentials("https://old.test", { mode: "session", cookies: [] })
  await manager.runCheckin([a, b], ["a"])
  const pruned = await manager.pruneLinks([a])
  assert.ok(pruned.credentials.a)
  assert.equal(pruned.credentials.b, undefined)
  assert.ok(pruned.probes.a)
  assert.equal(pruned.probes.b, undefined)
  const data = await loadCredentials(dir)
  assert.deepEqual(Object.keys(data.credentials), ["https://a.test"])
  const state = await loadCheckinState(dir)
  assert.deepEqual(Object.keys(state.results), ["a"])
})

test("confirmLogin signals the active browser login and reports unknown ids", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-confirm-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let confirmed = false
  let finish
  const pending = new Promise((resolve) => {
    finish = resolve
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: async () => statusOk(),
    browserLogin: async () => ({
      promise: pending.then(() => ({ credential: { mode: "session", cookies: [] } })),
      confirm: () => {
        confirmed = true
        finish()
      },
      abort: async () => {},
    }),
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const linkA = link("a", "https://a.test/")
  const running = manager.startLogin(linkA)
  for (let i = 0; i < 20 && manager.activeLogins.size === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(await manager.confirmLogin("missing"), false)
  assert.equal(await manager.confirmLogin("a"), true)
  assert.equal(confirmed, true)
  assert.deepEqual(await running, { ok: true })
  assert.equal(manager.activeLogins.size, 0)
})

test("cancelLogin aborts an active browser login and clears the active slot", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-cancel-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let aborted = false
  let releaseAbort
  const pending = new Promise((_, reject) => {
    releaseAbort = () => reject(new Error("登录已取消"))
  })
  const manager = createCheckinManager({
    dataDir: dir,
    fetchImpl: async () => statusOk(),
    browserLogin: async () => ({
      promise: pending,
      abort: async () => {
        aborted = true
        releaseAbort()
      },
    }),
    now: () => BEIJING_0805,
    sleepImpl: async () => {},
  })
  const linkA = link("a", "https://a.test/")
  const running = manager.startLogin(linkA)
  for (let i = 0; i < 20 && manager.activeLogins.size === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(manager.activeLogins.size, 1)
  assert.equal(await manager.cancelLogin("a"), true)
  await assert.rejects(running, /登录已取消/)
  assert.equal(aborted, true)
  assert.equal(manager.activeLogins.size, 0)
})
