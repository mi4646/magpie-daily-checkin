import {
  MAX_RETRIES,
  beijingDate,
  beijingMinutes,
  describeSchedule,
  ensureToday,
  normalizeCheckinState,
  normalizeSchedule,
  planForDay,
  DEFAULT_SCHEDULE,
} from "./schedule.mjs"
import {
  adapterById,
  adapterOptions,
  adapters,
  newApiAdapter,
  sleep,
} from "./adapters.mjs"
import {
  loadCheckinState,
  loadCheckinSettings,
  loadCredentials,
  saveCheckinState,
  saveCheckinSettings,
  saveCredentials,
} from "./checkin-store.mjs"
import { captureProfileCookies, startSiteLogin } from "./browser-login.mjs"
import { ensureExtensionFolder, runTurnstileBrowserCheckin } from "./turnstile-browser.mjs"

const PROBE_TTL_MS = 5 * 60_000
const PROBE_TIMEOUT_MS = 6_000
const AUTO_GAP_MIN_MS = 1_000
const AUTO_GAP_MAX_MS = 3_000
const RETRY_MIN_MS = 15 * 60_000
const RETRY_MAX_MS = 45 * 60_000
const RESERVED_MODES = new Set(["auto", "off", ...adapters.map((adapter) => adapter.id)])
const EXCLUDED_HOSTS = new Set(["emrank.tech"])

function validMode(value) {
  const mode = typeof value === "string" ? value : "auto"
  return RESERVED_MODES.has(mode) ? mode : "auto"
}

export function originOf(url) {
  return new URL(url).origin
}

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ""
  }
}

function probeLabel(status) {
  if (status === "disabled-feature") return "未开放签到"
  if (status === "unsupported") return "不支持接口签到"
  if (status === "unreachable") return "不可达"
  if (status === "excluded") return "由 EMRank 插件签到"
  if (status === "off") return "接口签到已关闭"
  return ""
}

function defaultProbeMessage(status) {
  if (status === "disabled-feature") return "站点未启用签到功能"
  if (status === "unsupported") return "未找到签到接口"
  if (status === "unreachable") return "无法访问站点"
  if (status === "excluded") return "本插件不重复适配"
  if (status === "off") return "在编辑里可重新开启"
  return ""
}

function endOfBeijingDay(nowMs) {
  const dayMs = 24 * 60 * 60 * 1000
  const offset = 8 * 60 * 60 * 1000
  const dayIndex = Math.floor((nowMs + offset) / dayMs)
  return (dayIndex + 1) * dayMs - offset
}

function errorMessage(error) {
  const text = String(error?.message || error || "未知错误").replace(/\s+/g, " ").trim()
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

function isRetryDue(result, nowMs) {
  return Boolean(
    result &&
      result.state === "failed" &&
      result.transient &&
      Number.isFinite(result.nextRetryAt) &&
      result.nextRetryAt <= nowMs,
  )
}

function snapshotProbe(probe) {
  return {
    status: probe.status,
    adapter: probe.adapter || null,
    adapterName: probe.adapterName || "",
    label: probe.label || "",
    message: probe.message || "",
    turnstile: Boolean(probe.turnstile),
    probedAt: probe.probedAt || 0,
  }
}

export function createCheckinManager({
  dataDir,
  options = {},
  now = () => Date.now(),
  random = Math.random,
  fetchImpl,
  browserLogin = startSiteLogin,
  loadLinks = null,
  logger = console,
  sleepImpl = sleep,
  autoGapMs = (rand) => AUTO_GAP_MIN_MS + Math.floor(rand() * (AUTO_GAP_MAX_MS - AUTO_GAP_MIN_MS + 1)),
  retryDelayMs = (rand) => RETRY_MIN_MS + Math.floor(rand() * (RETRY_MAX_MS - RETRY_MIN_MS + 1)),
  probeTtlMs = PROBE_TTL_MS,
  probeTimeoutMs = PROBE_TIMEOUT_MS,
  loginTimeoutMs = 5 * 60_000,
  schedulerIntervalMs = 30_000,
  profileDir = null,
  captureBrowserCookies = captureProfileCookies,
  browserCheckin = runTurnstileBrowserCheckin,
} = {}) {
  if (!dataDir) throw new Error("缺少数据目录")
  const nowFn = typeof now === "function" ? now : () => Number(now)
  const randFn = typeof random === "function" ? random : () => Number(random)
  const adapterCtx = (extra = {}) => ({
    fetch: fetchImpl,
    now: () => nowFn(),
    ...extra,
  })

  const manager = {
    dataDir,
    options,
    settings: normalizeSchedule(DEFAULT_SCHEDULE),
    turnstileAuto: false,
    state: normalizeCheckinState(null),
    credentials: {},
    probes: new Map(),
    activeLogins: new Map(),
    loginStarting: false,
    locks: new Map(),
    timer: null,
    loaded: null,
    adapterOptions: adapterOptions(),

    async withLock(key, fn) {
      const previous = manager.locks.get(key) || Promise.resolve()
      let release
      const gate = new Promise((resolve) => {
        release = resolve
      })
      const tail = previous.catch(() => {}).then(() => gate)
      manager.locks.set(key, tail)
      await previous.catch(() => {})
      try {
        return await fn()
      } finally {
        release()
        if (manager.locks.get(key) === tail) manager.locks.delete(key)
      }
    },

    async ensureLoaded() {
      if (!manager.loaded) {
        manager.loaded = (async () => {
          const saved = await loadCheckinSettings(dataDir)
          try {
            manager.settings = normalizeSchedule(saved.schedule || DEFAULT_SCHEDULE)
          } catch {
            manager.settings = normalizeSchedule(DEFAULT_SCHEDULE)
          }
          manager.turnstileAuto = saved.turnstileAuto === true
          manager.state = await loadCheckinState(dataDir)
          const data = await loadCredentials(dataDir)
          manager.credentials = data.credentials
          try {
            ensureExtensionFolder(dataDir)
          } catch {
            /* extension files ship with the plugin; missing is non-fatal */
          }
        })().catch((error) => {
          manager.loaded = null
          throw error
        })
      }
      await manager.loaded
    },

    async writeCredentials(origin, credential) {
      await manager.withLock("credentials", async () => {
        const data = await loadCredentials(dataDir)
        data.credentials[origin] = credential
        manager.credentials = data.credentials
        await saveCredentials(dataDir, data)
      })
    },

    async deleteCredential(origin) {
      await manager.withLock("credentials", async () => {
        const data = await loadCredentials(dataDir)
        if (!(origin in data.credentials)) {
          manager.credentials = data.credentials
          return
        }
        delete data.credentials[origin]
        manager.credentials = data.credentials
        await saveCredentials(dataDir, data)
      })
    },

    async probeLink(link, { force = false, timeoutMs = probeTimeoutMs } = {}) {
      const mode = validMode(link.checkinMode)
      const signature = `${link.url}|${mode}`
      const cached = manager.probes.get(link.id)
      const timestamp = nowFn()
      if (!force && cached && cached.signature === signature && timestamp - cached.probedAt < probeTtlMs) {
        return cached.result
      }
      let result
      if (mode === "off") {
        result = { status: "off", label: probeLabel("off"), message: defaultProbeMessage("off") }
      } else if (mode === "auto" && EXCLUDED_HOSTS.has(hostOf(link.url))) {
        result = {
          status: "excluded",
          label: probeLabel("excluded"),
          message: defaultProbeMessage("excluded"),
        }
      } else {
        const candidates = mode === "auto" ? adapters : [adapterById(mode)].filter(Boolean)
        let chosen = null
        for (const adapter of candidates) {
          let probe
          try {
            probe = await adapter.probe(originOf(link.url), adapterCtx({ timeoutMs }))
          } catch (error) {
            probe = { status: "unreachable", message: errorMessage(error) }
          }
          chosen = { adapter, probe }
          if (probe.status !== "unsupported") break
        }
        if (!chosen) {
          result = { status: "unsupported", label: probeLabel("unsupported"), message: "未找到签到接口" }
        } else {
          const { adapter, probe } = chosen
          result = {
            ...probe,
            adapter: probe.adapter || adapter.id,
            adapterName: probe.adapterName || adapter.name,
            label: probe.label || probeLabel(probe.status),
            message: probe.message || defaultProbeMessage(probe.status),
          }
        }
      }
      result = { ...result, probedAt: timestamp }
      manager.probes.set(link.id, { signature, probedAt: timestamp, result })
      return result
    },

    async openUrlFor(link) {
      await manager.ensureLoaded()
      const result = manager.state.results[link.id]
      let probe = manager.probes.get(link.id)?.result
      if (!probe && result?.state === "manual") {
        try {
          probe = await manager.probeLink(link)
        } catch {
          probe = null
        }
      }
      const needsWeb = result?.state === "manual" || (probe?.status === "supported" && probe?.turnstile === true)
      if (!needsWeb) return link.url
      const mode = validMode(link.checkinMode)
      const adapter = adapterById(probe?.adapter) || (mode !== "auto" ? adapterById(mode) : null)
      if (typeof adapter?.checkinUrl !== "function") return link.url
      try {
        return adapter.checkinUrl(originOf(link.url))
      } catch {
        return link.url
      }
    },

    _snapshot(links) {
      const timestamp = nowFn()
      ensureToday(manager.state, manager.settings, timestamp, randFn)
      const probes = {}
      const credentials = {}
      const results = {}
      for (const link of links) {
        const cached = manager.probes.get(link.id)
        if (cached) probes[link.id] = snapshotProbe(cached.result)
        let origin = ""
        try {
          origin = originOf(link.url)
        } catch {
          origin = ""
        }
        const credential = origin ? manager.credentials[origin] : null
        credentials[link.id] = credential ? { savedAt: credential.savedAt || 0 } : null
        const result = manager.state.results[link.id]
        if (result) results[link.id] = result
      }
      const description = describeSchedule(manager.settings, manager.state, timestamp)
      return {
        settings: { ...manager.settings },
        turnstileAuto: manager.turnstileAuto,
        description,
        probes,
        results,
        credentials,
        adapterOptions: manager.adapterOptions,
        today: { date: manager.state.day },
        auto: manager.state.auto
          ? {
              day: manager.state.auto.day,
              startedAt: manager.state.auto.startedAt,
              finishedAt: manager.state.auto.finishedAt,
            }
          : null,
      }
    },

    async snapshot(links) {
      await manager.ensureLoaded()
      return manager._snapshot(links)
    },

    async probeLinks(links, { ids, force = false } = {}) {
      await manager.ensureLoaded()
      const known = new Set(links.map((link) => link.id))
      for (const id of [...manager.probes.keys()]) if (!known.has(id)) manager.probes.delete(id)
      const wanted = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null
      const targets = links.filter((link) => !wanted || wanted.has(link.id))
      await Promise.all(
        targets.map((link) =>
          manager.probeLink(link, { force }).catch((error) => {
            manager.probes.set(link.id, {
              signature: `${link.url}|${validMode(link.checkinMode)}`,
              probedAt: nowFn(),
              result: {
                status: "unreachable",
                adapter: null,
                adapterName: "",
                label: probeLabel("unreachable"),
                message: errorMessage(error),
                probedAt: nowFn(),
              },
            })
          }),
        ),
      )
      return manager._snapshot(links)
    },

    applyAutoRetry(result, existing, timestamp) {
      if (result.state !== "failed" || !result.transient) return result
      const used = Number(existing?.retryCount) || 0
      if (used >= MAX_RETRIES) {
        if (used > 0) {
          result.retryCount = used
          result.message = `${result.message} · 重试次数已用完`
        }
        return result
      }
      const delay = Math.max(0, Math.floor(Number(retryDelayMs(randFn)) || 0))
      let nextRetryAt = timestamp + delay
      const latest = endOfBeijingDay(timestamp) - 60_000
      if (nextRetryAt > latest) nextRetryAt = latest
      if (nextRetryAt <= timestamp + 1_000) {
        result.message = `${result.message} · 今日不再自动重试`
        return result
      }
      const retryCount = used + 1
      result.retryCount = retryCount
      result.nextRetryAt = nextRetryAt
      result.message = `${result.message} · 稍后自动重试（${retryCount}/${MAX_RETRIES}）`
      return result
    },

    async runBrowserManualCheckin(link, { origin, probe, adapter, credential }) {
      if (typeof browserCheckin !== "function" || typeof adapter?.checkinStatus !== "function") return null
      if (typeof captureBrowserCookies !== "function") return null
      let extensionDir = ""
      try {
        extensionDir = ensureExtensionFolder(dataDir)
      } catch {
        /* missing extension files surface as a browser response timeout */
      }
      const browser = options?.browser || ""
      let run = null
      try {
        run = await browserCheckin({
          origin,
          browser,
          profileDir: profileDir || undefined,
          extensionDir,
          getCookies: () => manager.credentials[origin]?.cookies || credential.cookies || [],
          checkStatus: async () => {
            const current = manager.credentials[origin] || credential
            const response = await manager.withLock(`origin:${origin}`, () =>
              adapter.checkinStatus(origin, current, { ...adapterCtx(), probe, now: () => nowFn() }),
            )
            if (response?.credential) await manager.writeCredentials(origin, response.credential)
            return response?.result || null
          },
          log: (message) => logger?.warn?.(`[daily-checkin] ${message}`),
        })
      } catch (error) {
        logger?.warn?.(`[daily-checkin] browser web check-in failed: ${errorMessage(error)}`)
      }
      if (run?.reason) logger?.warn?.(`[daily-checkin] browser web check-in: ${run.reason}`)
      if (run?.sawReady) {
        try {
          const cookies = await captureBrowserCookies({
            browser,
            executable: run?.executable,
            profileDir: run?.profileDir || profileDir || undefined,
            origin,
          })
          if (Array.isArray(cookies) && cookies.length) {
            const verified = await manager.withLock(`origin:${origin}`, () =>
              adapter.verify(origin, { cookies, localStorage: {} }, adapterCtx()),
            )
            if (verified?.ok && verified.credential) await manager.writeCredentials(origin, verified.credential)
          }
        } catch (error) {
          logger?.warn?.(`[daily-checkin] syncing browser session failed: ${errorMessage(error)}`)
        }
      }
      const result = run?.result
      return result?.state === "done" || result?.state === "claimed" ? result : null
    },

    async runSingleLocked(link, { auto = false, existing = null } = {}) {
      let probe
      try {
        probe = await manager.probeLink(link)
      } catch {
        return null
      }
      if (probe.status !== "supported") return null
      const adapter = adapterById(probe.adapter) || (probe.adapter === newApiAdapter.id ? newApiAdapter : null)
      if (!adapter) return null
      const origin = originOf(link.url)
      const timestamp = nowFn()
      const credential = manager.credentials[origin]
      if (!credential) {
        return {
          state: "need_login",
          expired: false,
          message: "尚未登录，点「登录」获取站点会话",
          attemptedAt: timestamp,
        }
      }
      let outcome
      try {
        const response = await manager.withLock(`origin:${origin}`, () =>
          adapter.checkin(origin, credential, {
            ...adapterCtx(),
            probe,
            now: () => nowFn(),
          }),
        )
        if (response?.credential) await manager.writeCredentials(origin, response.credential)
        outcome = response?.result || { state: "failed", message: "适配器没有返回结果" }
      } catch (error) {
        outcome = { state: "failed", transient: true, message: `签到异常：${errorMessage(error)}` }
      }
      let result = { ...outcome, attemptedAt: timestamp }
      if (outcome.state === "manual" && manager.turnstileAuto) {
        const automated = await manager.runBrowserManualCheckin(link, { origin, probe, adapter, credential })
        if (automated) result = { ...automated, attemptedAt: timestamp }
      }
      if (result.state === "need_login" && result.expired === undefined) result.expired = true
      if (auto) manager.applyAutoRetry(result, existing, timestamp)
      return result
    },

    async runCheckin(links, ids, { auto = false, allowDisabled = false } = {}) {
      await manager.ensureLoaded()
      return manager.withLock("engine", async () => {
        const timestamp = nowFn()
        ensureToday(manager.state, manager.settings, timestamp, randFn)
        const byId = new Map(links.map((link) => [link.id, link]))
        const wanted =
          Array.isArray(ids) && ids.length
            ? ids.map(String).filter((id) => byId.has(id))
            : links.filter((link) => link.enabled || allowDisabled).map((link) => link.id)
        const results = {}
        let first = true
        for (const id of wanted) {
          const link = byId.get(id)
          if (!link) continue
          if (!link.enabled && !allowDisabled) continue
          if (!first && auto) await sleepImpl(autoGapMs(randFn))
          first = false
          const existing = manager.state.results[id] || null
          const outcome = await manager.runSingleLocked(link, { auto, existing })
          if (!outcome) continue
          manager.state.results[id] = outcome
          results[id] = outcome
          await saveCheckinState(dataDir, manager.state)
        }
        return { results, snapshot: manager._snapshot(links) }
      })
    },

    async syncManual(links) {
      await manager.ensureLoaded()
      ensureToday(manager.state, manager.settings, nowFn(), randFn)
      const targets = links.filter((link) => manager.state.results[link.id]?.state === "manual")
      if (!targets.length) return manager._snapshot(links)
      for (const link of targets) {
        let probe
        try {
          probe = await manager.probeLink(link)
        } catch {
          continue
        }
        if (probe.status !== "supported") continue
        const adapter = adapterById(probe.adapter) || (probe.adapter === newApiAdapter.id ? newApiAdapter : null)
        if (typeof adapter?.checkinStatus !== "function") continue
        const origin = originOf(link.url)
        const credential = manager.credentials[origin]
        if (!credential) continue
        let response
        try {
          response = await manager.withLock(`origin:${origin}`, () =>
            adapter.checkinStatus(origin, credential, {
              ...adapterCtx(),
              probe,
              now: () => nowFn(),
            }),
          )
        } catch {
          continue
        }
        if (response?.credential) await manager.writeCredentials(origin, response.credential)
        if (response?.result?.state !== "done") continue
        await manager.withLock("engine", async () => {
          if (manager.state.results[link.id]?.state !== "manual") return
          manager.state.results[link.id] = { ...response.result, attemptedAt: nowFn() }
          await saveCheckinState(dataDir, manager.state)
        })
      }
      return manager._snapshot(links)
    },

    async saveSettings(links, input) {
      await manager.ensureLoaded()
      return manager.withLock("engine", async () => {
        const schedule = normalizeSchedule(input)
        manager.settings = schedule
        if (typeof input?.turnstileAuto === "boolean") manager.turnstileAuto = input.turnstileAuto
        await saveCheckinSettings(dataDir, { schedule, turnstileAuto: manager.turnstileAuto })
        const timestamp = nowFn()
        ensureToday(manager.state, schedule, timestamp, randFn)
        manager.state.plan = planForDay(schedule, beijingDate(timestamp), randFn)
        await saveCheckinState(dataDir, manager.state)
        return manager._snapshot(links)
      })
    },

    async clearCredential(link, links) {
      await manager.ensureLoaded()
      return manager.withLock("engine", async () => {
        const origin = originOf(link.url)
        await manager.deleteCredential(origin)
        return manager._snapshot(links)
      })
    },

    async startLogin(link) {
      await manager.ensureLoaded()
      if (manager.activeLogins.size > 0 || manager.loginStarting) {
        throw new Error("已有登录窗口正在进行，请先完成或取消")
      }
      manager.loginStarting = true
      let session
      let origin
      let adapter
      try {
        const probe = await manager.probeLink(link)
        if (probe.status !== "supported") {
          throw new Error("该站点当前不支持接口签到")
        }
        adapter =
          adapterById(probe.adapter) ||
          (validMode(link.checkinMode) !== "auto" ? adapterById(validMode(link.checkinMode)) : null)
        if (!adapter) throw new Error("未检测到可用的签到适配器")
        origin = originOf(link.url)
        session = await browserLogin({
        origin,
        loginUrl: adapter.loginUrl ? adapter.loginUrl(origin) : origin,
        browser: options?.browser || "",
        profileDir: profileDir || undefined,
        timeoutMs: loginTimeoutMs,
        log: (message) => logger?.warn?.(`[daily-checkin] ${message}`),
        verify: (raw) =>
          manager.withLock(`origin:${origin}`, () => adapter.verify(origin, raw, adapterCtx())),
        })
      } finally {
        manager.loginStarting = false
      }
      manager.activeLogins.set(link.id, { link, origin, adapter, session })
      try {
        const result = await session.promise
        const credential = { ...result.credential, adapter: adapter.id, savedAt: nowFn() }
        await manager.withLock("engine", async () => {
          await manager.writeCredentials(origin, credential)
          const timestamp = nowFn()
          ensureToday(manager.state, manager.settings, timestamp, randFn)
          const existing = manager.state.results[link.id]
          if (existing && existing.state === "need_login") {
            delete manager.state.results[link.id]
            await saveCheckinState(dataDir, manager.state)
          }
        })
        return { ok: true }
      } finally {
        manager.activeLogins.delete(link.id)
      }
    },

    async cancelLogin(linkId) {
      const entry = manager.activeLogins.get(linkId)
      if (!entry) return false
      await entry.session.abort()
      return true
    },

    async confirmLogin(linkId) {
      const entry = manager.activeLogins.get(linkId)
      if (!entry || typeof entry.session?.confirm !== "function") return false
      entry.session.confirm()
      return true
    },

    async pruneLinks(links) {
      await manager.ensureLoaded()
      return manager.withLock("engine", async () => {
        const ids = new Set(links.map((link) => link.id))
        const origins = new Set()
        for (const link of links) {
          try {
            origins.add(originOf(link.url))
          } catch {
            /* skip malformed */
          }
        }
        let stateChanged = false
        for (const id of Object.keys(manager.state.results)) {
          if (!ids.has(id)) {
            delete manager.state.results[id]
            stateChanged = true
          }
        }
        for (const id of [...manager.probes.keys()]) if (!ids.has(id)) manager.probes.delete(id)
        if (stateChanged) await saveCheckinState(dataDir, manager.state)
        await manager.withLock("credentials", async () => {
          const data = await loadCredentials(dataDir)
          let changed = false
          for (const origin of Object.keys(data.credentials)) {
            if (!origins.has(origin)) {
              delete data.credentials[origin]
              changed = true
            }
          }
          manager.credentials = data.credentials
          if (changed) await saveCredentials(dataDir, data)
        })
        return manager._snapshot(links)
      })
    },

    async autoTick(links = null) {
      await manager.ensureLoaded()
      let list = links
      if (!Array.isArray(list)) {
        try {
          list = loadLinks ? await loadLinks() : []
        } catch {
          list = []
        }
      }
      if (!Array.isArray(list) || list.length === 0) return { ran: false }
      return manager.withLock("engine", async () => {
        const timestamp = nowFn()
        ensureToday(manager.state, manager.settings, timestamp, randFn)
        if (!manager.settings.enabled) return { ran: false }
        const today = beijingDate(timestamp)
        const plan = manager.state.plan
        const autoDue = manager.state.auto?.day !== today && plan && beijingMinutes(timestamp) >= plan.minutes
        if (autoDue) {
          const startedAt = timestamp
          let first = true
          for (const link of list) {
            if (!link.enabled) continue
            const existing = manager.state.results[link.id]
            if (existing && (existing.state === "claimed" || existing.state === "done" || existing.state === "manual")) {
              continue
            }
            if (!first) await sleepImpl(autoGapMs(randFn))
            first = false
            const outcome = await manager.runSingleLocked(link, { auto: true, existing })
            if (!outcome) continue
            manager.state.results[link.id] = outcome
            await saveCheckinState(dataDir, manager.state)
          }
          manager.state.auto = { day: today, startedAt, finishedAt: nowFn() }
          await saveCheckinState(dataDir, manager.state)
          return { ran: true, kind: "auto" }
        }
        if (manager.state.auto?.day === today) {
          const due = list.filter((link) => link.enabled && isRetryDue(manager.state.results[link.id], timestamp))
          if (due.length) {
            let first = true
            for (const link of due) {
              if (!first) await sleepImpl(autoGapMs(randFn))
              first = false
              const existing = manager.state.results[link.id]
              const outcome = await manager.runSingleLocked(link, { auto: true, existing })
              if (!outcome) continue
              manager.state.results[link.id] = outcome
              await saveCheckinState(dataDir, manager.state)
            }
            return { ran: true, kind: "retry" }
          }
        }
        return { ran: false }
      })
    },

    kick(links) {
      manager.autoTick(links).catch((error) => {
        logger?.warn?.(`[daily-checkin] auto check-in failed: ${errorMessage(error)}`)
      })
    },

    startScheduler() {
      if (manager.timer) return
      const tick = () => {
        manager
          .autoTick()
          .catch((error) => logger?.warn?.(`[daily-checkin] auto check-in failed: ${errorMessage(error)}`))
      }
      manager.timer = setInterval(tick, schedulerIntervalMs)
      manager.timer.unref?.()
      tick()
    },

    stopScheduler() {
      if (manager.timer) clearInterval(manager.timer)
      manager.timer = null
    },

    async close() {
      manager.stopScheduler()
      const entries = [...manager.activeLogins.values()]
      await Promise.all(entries.map((entry) => entry.session.abort().catch(() => {})))
      manager.activeLogins.clear()
    },
  }

  return manager
}
