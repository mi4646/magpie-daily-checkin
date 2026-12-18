import { beijingDate } from "./schedule.mjs"

const REQUEST_TIMEOUT_MS = 10_000

function parseBool(value) {
  return value === true || value === 1 || value === "1" || value === "true"
}

function cleanOrigin(origin) {
  return new URL(origin).origin
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function request(origin, path, options = {}, ctx = {}) {
  const fetchImpl = ctx.fetch || globalThis.fetch
  const timeoutMs = ctx.timeoutMs || REQUEST_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${cleanOrigin(origin)}${path}`, { ...options, signal: controller.signal })
    const text = await res.text()
    let json = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    return { res, json, text }
  } catch (error) {
    const aborted =
      error?.name === "AbortError" || error?.name === "TimeoutError" || error?.cause?.name === "AbortError"
    return { networkError: true, message: aborted ? "连接超时" : "网络错误", error }
  } finally {
    clearTimeout(timer)
  }
}

export function cookieHeader(cookies) {
  return (Array.isArray(cookies) ? cookies : [])
    .filter((cookie) => cookie && cookie.name && cookie.value !== undefined && cookie.value !== null && cookie.value !== "")
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ")
}

function getSetCookieHeaders(res) {
  if (typeof res.headers.getSetCookie === "function") return res.headers.getSetCookie()
  const raw = res.headers.get("set-cookie")
  if (!raw) return []
  return raw.split(/,(?=\s*[^;=,\s]+=)/)
}

function parseSetCookie(header) {
  const first = String(header || "").split(";")[0]
  const index = first.indexOf("=")
  if (index <= 0) return null
  const name = first.slice(0, index).trim()
  const value = first.slice(index + 1).trim()
  const pathMatch = /;\s*path=([^;]+)/i.exec(header)
  const domainMatch = /;\s*domain=([^;]+)/i.exec(header)
  return { name, value, path: pathMatch ? pathMatch[1].trim() : "/", domain: domainMatch ? domainMatch[1].trim() : "" }
}

function mergeSetCookies(cookies, res, hostname) {
  const next = (Array.isArray(cookies) ? cookies : []).map((cookie) => ({ ...cookie }))
  for (const header of getSetCookieHeaders(res)) {
    const parsed = parseSetCookie(header)
    if (!parsed) continue
    const exact = next.find((cookie) => cookie.name === parsed.name && (cookie.path || "/") === parsed.path)
    const existing = exact || next.find((cookie) => cookie.name === parsed.name)
    if (parsed.value === "") {
      const index = next.indexOf(existing)
      if (index >= 0) next.splice(index, 1)
      continue
    }
    if (existing) {
      existing.value = parsed.value
      existing.path = parsed.path
      if (parsed.domain) existing.domain = parsed.domain
    } else {
      next.push({
        name: parsed.name,
        value: parsed.value,
        domain: parsed.domain || hostname,
        path: parsed.path,
      })
    }
  }
  return next
}

function isAuthFailure(status, json) {
  if (status === 401) return true
  const code = String(json?.code || "")
  if (code === "AUTH_UNAUTHORIZED" || code === "AUTH_SESSION_REQUIRED" || code === "AUTH_SESSION_MISMATCH") return true
  const message = String(json?.message || "")
  return /unauthorized|invalid access token|not logged in|未登录/i.test(message)
}

function freshCopy(raw) {
  const localStorage = {}
  if (raw?.localStorage && typeof raw.localStorage === "object") {
    for (const [key, value] of Object.entries(raw.localStorage)) {
      if (typeof value === "string" && key.length <= 200 && value.length <= 8192) localStorage[key] = value
    }
  }
  const cookies = (Array.isArray(raw?.cookies) ? raw.cookies : [])
    .filter((cookie) => cookie && typeof cookie.name === "string" && typeof cookie.value === "string")
    .map((cookie) => ({
      name: cookie.name,
      value: cookie.value,
      domain: typeof cookie.domain === "string" ? cookie.domain : "",
      path: typeof cookie.path === "string" ? cookie.path : "/",
    }))
  return { adapter: "new-api", cookies, localStorage }
}

async function refreshSession(origin, credential, ctx = {}) {
  const base = cleanOrigin(origin)
  const hostname = new URL(base).hostname
  const cookie = cookieHeader(credential.cookies)
  if (!credential.cookies?.some((item) => item.name === "new_api_refresh" && item.value)) {
    return { ok: false, missing: true, error: "未找到登录会话" }
  }
  const result = await request(
    base,
    "/api/user/auth/refresh",
    {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: base,
        Referer: `${base}/`,
        Accept: "application/json",
      },
    },
    ctx,
  )
  if (result.networkError) {
    return { ok: false, transient: true, error: `${result.message}，请稍后重试` }
  }
  const { res, json } = result
  if (res.ok && json?.success !== false && typeof json?.data?.access_token === "string") {
    const cookies = mergeSetCookies(credential.cookies, res, hostname)
    const expiresAt = Number(json.data.access_expires_at)
    return {
      ok: true,
      cookies,
      accessToken: json.data.access_token,
      accessExpiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt * 1000 : 0,
      session: json.data.session || null,
    }
  }
  if (res.status === 429 || res.status >= 500) {
    return { ok: false, transient: true, error: `HTTP ${res.status}，请稍后重试` }
  }
  if (isAuthFailure(res.status, json) || res.status === 403 || res.status === 409 || res.status === 422) {
    return { ok: false, expired: true, error: "登录已过期，请重新登录" }
  }
  return { ok: false, error: String(json?.message || `HTTP ${res.status}`) }
}

function applyRefresh(credential, refreshed) {
  credential.cookies = refreshed.cookies
  credential.accessToken = refreshed.accessToken
  credential.accessExpiresAt = refreshed.accessExpiresAt
  credential.mode = "session"
  if (refreshed.session) credential.session = refreshed.session
}

function collectLocalStorageTokens(localStorage) {
  const tokens = []
  const seen = new Set()
  const add = (value) => {
    if (typeof value !== "string") return
    const token = value.trim()
    if (token.length < 8 || token.length > 4096 || seen.has(token)) return
    seen.add(token)
    tokens.push(token)
  }
  const visit = (value, depth) => {
    if (depth > 3 || value === null || value === undefined) return
    if (typeof value === "string") {
      add(value)
      if ((value.startsWith("{") && value.endsWith("}")) || (value.startsWith("[") && value.endsWith("]"))) {
        try {
          visit(JSON.parse(value), depth + 1)
        } catch {
          /* not JSON */
        }
      }
      return
    }
    if (typeof value !== "object") return
    for (const [key, nested] of Object.entries(value)) {
      if (Array.isArray(nested)) {
        for (const item of nested) visit(item, depth + 1)
      } else if (/token|access|auth|session|credential/i.test(key)) {
        visit(nested, depth + 1)
      }
    }
  }
  for (const [key, value] of Object.entries(localStorage || {})) {
    if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
      try {
        visit(JSON.parse(value), 0)
        continue
      } catch {
        /* plain string */
      }
    }
    if (/token|access|auth|session|credential/i.test(key)) visit(value, 0)
  }
  return tokens.slice(0, 5)
}

function legacyUserHeader(localStorage) {
  for (const value of Object.values(localStorage || {})) {
    if (typeof value !== "string" || !value.startsWith("{")) continue
    try {
      const parsed = JSON.parse(value)
      const id = parsed?.id ?? parsed?.user_id ?? parsed?.userId
      if (Number.isInteger(Number(id)) && Number(id) > 0) return String(id)
    } catch {
      /* not JSON */
    }
  }
  return ""
}

async function verifyLegacy(origin, credential, ctx) {
  const base = cleanOrigin(origin)
  const tokens = collectLocalStorageTokens(credential.localStorage)
  if (!tokens.length) return { ok: false, error: "未检测到有效的站点登录会话" }
  const userId = legacyUserHeader(credential.localStorage)
  const cookies = cookieHeader(credential.cookies)
  for (const token of tokens) {
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" }
    if (cookies) headers.Cookie = cookies
    if (userId) headers["New-Api-User"] = userId
    const result = await request(base, "/api/user/self", { headers }, ctx)
    if (result.networkError) return { ok: false, transient: true, error: result.message }
    if (result.res.ok && result.json?.success !== false) {
      credential.accessToken = token
      credential.accessExpiresAt = 0
      credential.mode = "legacy"
      if (userId) credential.userId = userId
      return { ok: true, credential }
    }
  }
  return { ok: false, error: "未检测到有效的站点登录会话" }
}

export function findTodayReward(records, nowMs = Date.now()) {
  if (!Array.isArray(records)) return undefined
  const today = beijingDate(nowMs)
  const match = records.find((record) => record && record.checkin_date === today)
  return match ? match.quota_awarded : undefined
}

function formatAmount(value) {
  if (!Number.isFinite(value)) return ""
  if (Math.abs(value) >= 0.01) return value.toFixed(2)
  return value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")
}

export function formatNewApiReward(quota, meta = {}) {
  const value = Number(quota)
  if (!Number.isFinite(value) || value <= 0) return undefined
  const quotaPerUnit = Number(meta.quotaPerUnit) > 0 ? Number(meta.quotaPerUnit) : 500000
  const usd = value / quotaPerUnit
  const displayType = String(meta.quotaDisplayType || "USD").toUpperCase()
  if (displayType === "CNY") {
    const rate = Number(meta.usdExchangeRate) > 0 ? Number(meta.usdExchangeRate) : 1
    return `¥${formatAmount(usd * rate)}`
  }
  if (displayType === "CUSTOM") {
    const symbol = String(meta.customCurrencySymbol || "")
    const rate = Number(meta.customCurrencyExchangeRate) > 0 ? Number(meta.customCurrencyExchangeRate) : 1
    return `${symbol}${formatAmount(usd * rate)}`
  }
  if (displayType === "TOKENS") {
    return `${Math.round(value).toLocaleString("en-US")} Tokens`
  }
  return `$${formatAmount(usd)}`
}

function shorten(value, max = 100) {
  const text = String(value || "").replace(/\s+/g, " ").trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function needsLogin(message = "登录已过期，请重新登录") {
  return { state: "need_login", expired: true, message }
}

function isTurnstileMessage(message) {
  return /turnstile|captcha|人机|验证码|verification/i.test(String(message || ""))
}

function isAlreadyCheckedMessage(message) {
  return /already checked in today|今日已签到|今日已簽到/i.test(String(message || ""))
}

function isDisabledMessage(message) {
  return /check-in feature is not enabled|未开启签到|未启用签到/i.test(String(message || ""))
}

function failureFromResponse(result, { probe }) {
  const { res, json } = result
  if (res.status === 429 || res.status >= 500) {
    return { state: "failed", transient: true, message: `HTTP ${res.status}，稍后重试` }
  }
  if (isAuthFailure(res.status, json)) return needsLogin()
  if (!res.ok) {
    return { state: "failed", message: `签到接口返回 HTTP ${res.status}` }
  }
  const message = String(json?.message || json?.error?.message || `HTTP ${res.status}`)
  if (isAlreadyCheckedMessage(message)) {
    return { state: "done", message: "今日已签过" }
  }
  if (isDisabledMessage(message)) {
    return { state: "failed", message: "站点未启用签到功能" }
  }
  if (isTurnstileMessage(message)) {
    return { state: "manual", message: "站点要求人机验证，请点「打开」网页签到，完成后自动同步" }
  }
  return { state: "failed", message: `签到失败：${shorten(message)}` }
}

async function probeNewApi(origin, ctx = {}) {
  const base = cleanOrigin(origin)
  const result = await request(base, "/api/status", { headers: { Accept: "application/json" } }, ctx)
  if (result.networkError) return { status: "unreachable", message: result.message }
  const { res, json } = result
  if (!res.ok) {
    return res.status === 404
      ? { status: "unsupported", message: "未找到签到接口" }
      : { status: "unreachable", message: `HTTP ${res.status}` }
  }
  const data = json?.data && typeof json.data === "object" ? json.data : json
  if (!data || typeof data !== "object" || !("checkin_enabled" in data)) {
    return { status: "unsupported", message: "未找到签到接口" }
  }
  const meta = {
    systemName: typeof data.system_name === "string" ? data.system_name : "",
    quotaDisplayType: typeof data.quota_display_type === "string" ? data.quota_display_type : "USD",
    quotaPerUnit: Number(data.quota_per_unit) > 0 ? Number(data.quota_per_unit) : 500000,
    usdExchangeRate: Number(data.usd_exchange_rate) > 0 ? Number(data.usd_exchange_rate) : 1,
    customCurrencySymbol: typeof data.custom_currency_symbol === "string" ? data.custom_currency_symbol : "",
    customCurrencyExchangeRate:
      Number(data.custom_currency_exchange_rate) > 0 ? Number(data.custom_currency_exchange_rate) : 1,
    version: typeof data.version === "string" ? data.version : "",
  }
  const turnstile = parseBool(data.turnstile_check)
  const common = {
    adapter: "new-api",
    adapterName: "New API",
    turnstile,
    meta,
  }
  if (!parseBool(data.checkin_enabled)) {
    return { ...common, status: "disabled-feature", message: "站点未启用签到功能" }
  }
  return { ...common, status: "supported", message: "" }
}

async function verifyCookieSession(origin, credential, ctx) {
  const cookie = cookieHeader(credential.cookies)
  if (!cookie) return null
  const userId = legacyUserHeader(credential.localStorage)
  if (!userId) return null
  const headers = { Accept: "application/json", Cookie: cookie, "New-Api-User": userId }
  const result = await request(origin, "/api/user/self", { headers }, ctx)
  if (result.networkError) return { ok: false, transient: true, error: `${result.message}，请稍后重试` }
  if (result.res.ok && result.json?.success !== false) {
    credential.mode = "cookie"
    credential.userId = userId
    credential.accessToken = ""
    credential.accessExpiresAt = 0
    return { ok: true, credential }
  }
  return null
}

async function verifyNewApi(origin, raw, ctx = {}) {
  const credential = freshCopy(raw)
  const now = ctx.now ? ctx.now() : Date.now()
  credential.savedAt = now
  if (credential.cookies.some((cookie) => cookie.name === "new_api_refresh" && cookie.value)) {
    const refreshed = await refreshSession(origin, credential, ctx)
    if (refreshed.ok) {
      applyRefresh(credential, refreshed)
      return { ok: true, credential }
    }
    if (refreshed.transient) return { ok: false, transient: true, error: refreshed.error }
  }
  const legacy = await verifyLegacy(origin, credential, ctx)
  if (legacy.ok || legacy.transient) return legacy
  const cookieSession = await verifyCookieSession(origin, credential, ctx)
  if (cookieSession?.ok || cookieSession?.transient) return cookieSession
  return legacy
}

async function checkinNewApi(origin, credentialInput, ctx = {}) {
  const base = cleanOrigin(origin)
  const now = ctx.now ? ctx.now() : Date.now()
  const probe = ctx.probe || {}
  const credential = structuredClone(credentialInput)
  let token = ""

  if (credential.mode === "session") {
    if (credential.accessToken && credential.accessExpiresAt && credential.accessExpiresAt - now > 60_000) {
      token = credential.accessToken
    } else {
      const refreshed = await refreshSession(base, credential, ctx)
      if (!refreshed.ok) {
        if (refreshed.transient) {
          return {
            result: { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` },
            credential,
          }
        }
        return { result: needsLogin(refreshed.error || "登录已过期，请重新登录"), credential }
      }
      applyRefresh(credential, refreshed)
      token = refreshed.accessToken
    }
  } else if (credential.mode === "legacy" && credential.accessToken) {
    token = credential.accessToken
  } else if (credential.mode === "cookie" && credential.userId && cookieHeader(credential.cookies)) {
    token = ""
  } else {
    return { result: needsLogin("尚未登录，请先点「登录」"), credential }
  }

  const cookie = cookieHeader(credential.cookies)
  const headers = { Accept: "application/json" }
  if (token) headers.Authorization = `Bearer ${token}`
  if (cookie) headers.Cookie = cookie
  if (credential.userId) headers["New-Api-User"] = String(credential.userId)

  const getResult = await request(base, "/api/user/checkin", { headers }, ctx)
  if (getResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${getResult.message}，稍后重试` },
      credential,
    }
  }
  if (getResult.res.ok && getResult.json?.success !== false) {
    const data = getResult.json?.data || {}
    if (data.enabled === false) {
      return { result: { state: "failed", message: "站点未启用签到功能" }, credential }
    }
    const stats = data.stats || {}
    if (stats.checked_in_today === true) {
      const reward = formatNewApiReward(findTodayReward(stats.records, now), probe.meta)
      return {
        result: { state: "done", message: "今日已签过", ...(reward ? { reward } : {}) },
        credential,
      }
    }
    if (ctx.statusOnly) {
      return { result: { state: "pending", message: "今日尚未签到" }, credential }
    }
  } else {
    return { result: failureFromResponse(getResult, { probe, ctx }), credential }
  }

  const postResult = await request(
    base,
    "/api/user/checkin",
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: "{}",
    },
    ctx,
  )
  if (postResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
      credential,
    }
  }
  if (postResult.res.ok && postResult.json?.success === true) {
    const reward = formatNewApiReward(postResult.json?.data?.quota_awarded, probe.meta)
    return {
      result: { state: "claimed", message: postResult.json?.message || "签到成功", ...(reward ? { reward } : {}) },
      credential,
    }
  }
  return {
    result: failureFromResponse(postResult, { probe, ctx }),
    credential,
  }
}

async function checkinStatusNewApi(origin, credentialInput, ctx = {}) {
  return checkinNewApi(origin, credentialInput, { ...ctx, statusOnly: true })
}

export const newApiAdapter = {
  id: "new-api",
  name: "New API",
  loginUrl: (origin) => `${cleanOrigin(origin)}/login`,
  checkinUrl: (origin) => `${cleanOrigin(origin)}/profile`,
  probe: probeNewApi,
  verify: verifyNewApi,
  checkin: checkinNewApi,
  checkinStatus: checkinStatusNewApi,
}

export const adapters = [newApiAdapter]

export function adapterById(id) {
  return adapters.find((adapter) => adapter.id === id) || null
}

export function adapterOptions() {
  return adapters.map((adapter) => ({ id: adapter.id, name: adapter.name }))
}

export { REQUEST_TIMEOUT_MS, sleep }
