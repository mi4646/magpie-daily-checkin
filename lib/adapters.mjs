import vm from "node:vm"
import { beijingDate } from "./schedule.mjs"

const REQUEST_TIMEOUT_MS = 10_000
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
const esaCookies = new Map()

function parseBool(value) {
  return value === true || value === 1 || value === "1" || value === "true"
}

function cleanOrigin(origin) {
  return new URL(origin).origin
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function looksLikeEsaChallenge(res, text) {
  const contentType = res.headers?.get?.("content-type") || ""
  return res.status === 200 && /text\/html/i.test(contentType) && /arg1\s*=/.test(text) && /<script/i.test(text)
}

function solveEsaChallenge(html) {
  const scripts = [...String(html).matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1])
  const script = scripts.find((code) => /arg1\s*=/.test(code)) || scripts[0]
  if (!script) return null
  let cookieSet = ""
  const sandbox = {
    document: {
      get cookie() {
        return ""
      },
      set cookie(value) {
        cookieSet = String(value)
      },
      location: { reload() {}, href: "" },
    },
    location: { reload() {}, href: "" },
    navigator: { userAgent: BROWSER_UA },
    window: {},
    console,
    Date,
    Math,
    RegExp,
    String,
    Number,
    Array,
    Object,
    JSON,
    parseInt,
    encodeURIComponent,
    decodeURIComponent,
  }
  try {
    vm.runInNewContext(script, sandbox, { timeout: 3_000 })
  } catch {
    return null
  }
  if (!cookieSet) return null
  const pair = cookieSet.split(";")[0]
  const index = pair.indexOf("=")
  if (index <= 0) return null
  return { name: pair.slice(0, index).trim(), value: pair.slice(index + 1).trim() }
}

function cookieMapFromHeader(header) {
  const pairs = new Map()
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=")
    if (index <= 0) continue
    pairs.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  return pairs
}

function withEsaCookies(origin, headers) {
  const jar = esaCookies.get(origin)
  if (!jar?.size) return headers
  const next = { ...headers }
  const cookieKey = Object.keys(next).find((key) => key.toLowerCase() === "cookie") || "Cookie"
  const pairs = cookieMapFromHeader(next[cookieKey])
  for (const [name, value] of jar) pairs.set(name, value)
  next[cookieKey] = [...pairs].map(([name, value]) => `${name}=${value}`).join("; ")
  return next
}

function saveEsaCookies(origin, res, challengeCookie) {
  let jar = esaCookies.get(origin)
  if (!jar) {
    jar = new Map()
    esaCookies.set(origin, jar)
  }
  for (const header of getSetCookieHeaders(res)) {
    const parsed = parseSetCookie(header)
    if (parsed && parsed.value) jar.set(parsed.name, parsed.value)
  }
  if (challengeCookie?.name) jar.set(challengeCookie.name, challengeCookie.value)
}

async function request(origin, path, options = {}, ctx = {}) {
  const fetchImpl = ctx.fetch || globalThis.fetch
  const timeoutMs = ctx.timeoutMs || REQUEST_TIMEOUT_MS
  const url = `${cleanOrigin(origin)}${path}`
  const originKey = new URL(url).origin
  const headers = { "User-Agent": BROWSER_UA, ...(options.headers || {}) }
  const fetchOnce = async (requestHeaders) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(url, { ...options, headers: requestHeaders, signal: controller.signal })
      const text = await res.text()
      return { res, text }
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    let result = await fetchOnce(withEsaCookies(originKey, headers))
    for (let attempt = 0; attempt < 2 && looksLikeEsaChallenge(result.res, result.text); attempt += 1) {
      const challengeCookie = solveEsaChallenge(result.text)
      if (!challengeCookie) break
      saveEsaCookies(originKey, result.res, challengeCookie)
      result = await fetchOnce(withEsaCookies(originKey, headers))
    }
    const { res, text } = result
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

function sub2ApiSession(localStorage) {
  const raw = localStorage && typeof localStorage === "object" ? localStorage : {}
  let userId = ""
  if (typeof raw.auth_user === "string") {
    try {
      const user = JSON.parse(raw.auth_user)
      if (user?.id !== undefined && user?.id !== null) userId = String(user.id)
    } catch {
      /* ignore malformed auth_user */
    }
  }
  const expiresAt = Number(raw.token_expires_at)
  return {
    accessToken: typeof raw.auth_token === "string" ? raw.auth_token.trim() : "",
    refreshToken: typeof raw.refresh_token === "string" ? raw.refresh_token.trim() : "",
    accessExpiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0,
    userId,
  }
}

function sub2ApiOk(json) {
  return Boolean(json && (json.code === 0 || json.code === "0" || json.success === true))
}

function sub2ApiData(json) {
  return json && typeof json.data === "object" && json.data !== null ? json.data : {}
}

function sub2ApiProfile(origin, token, ctx) {
  return request(
    cleanOrigin(origin),
    "/api/v1/user/profile",
    { headers: { Accept: "application/json", Authorization: `Bearer ${token}` } },
    ctx,
  )
}

async function refreshSub2Api(origin, credential, ctx = {}) {
  const refreshToken = typeof credential.refreshToken === "string" ? credential.refreshToken : ""
  if (!refreshToken) return { ok: false, expired: true, error: "登录已过期，请重新登录" }
  const result = await request(
    cleanOrigin(origin),
    "/api/v1/auth/refresh",
    {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    },
    ctx,
  )
  if (result.networkError) return { ok: false, transient: true, error: `${result.message}，请稍后重试` }
  const { res, json } = result
  if (res.ok && sub2ApiOk(json) && typeof json?.data?.access_token === "string") {
    const now = ctx.now ? ctx.now() : Date.now()
    credential.accessToken = json.data.access_token
    if (typeof json.data.refresh_token === "string" && json.data.refresh_token) {
      credential.refreshToken = json.data.refresh_token
    }
    const expiresIn = Number(json.data.expires_in)
    credential.accessExpiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? now + expiresIn * 1000 : 0
    credential.mode = "sub2api"
    return { ok: true }
  }
  if (res.status === 429 || res.status >= 500) {
    return { ok: false, transient: true, error: `HTTP ${res.status}，稍后重试` }
  }
  if (res.status === 401 || res.status === 403 || isAuthFailure(res.status, json)) {
    return { ok: false, expired: true, error: "登录已过期，请重新登录" }
  }
  return { ok: false, error: shorten(json?.message || `HTTP ${res.status}`) }
}

function failureFromCheckinPlugin(result) {
  const { res, json } = result
  if (res.status === 429 || res.status >= 500) {
    return { state: "failed", transient: true, message: `HTTP ${res.status}，稍后重试` }
  }
  if (res.status === 401 || isAuthFailure(res.status, json)) return needsLogin("登录已过期，请重新登录")
  if (res.status === 409) return { state: "done", message: "今日已签过" }
  const message = String(json?.message || `HTTP ${res.status}`)
  if (/每日签到已暂停/.test(message)) return { state: "failed", message: "站点未启用签到功能" }
  if (res.status === 403) return { state: "failed", message: "账号不可用或没有权限执行此操作" }
  if (isTurnstileMessage(message)) {
    return { state: "manual", message: "站点要求人机验证，请点「打开」网页签到，完成后自动同步" }
  }
  return { state: "failed", message: `签到失败：${shorten(message)}` }
}

function looksLikeClaimStatus(result) {
  const { res, json } = result
  if (!res || res.status === 404 || !json || typeof json !== "object") return false
  if ("claimed_today" in json || "target_usd" in json) return true
  return /请先登录/.test(String(json.error || json.message || ""))
}

function failureFromSub2ApiClaim(result) {
  const { res, json } = result
  if (res.status === 429 || res.status >= 500) {
    return { state: "failed", transient: true, message: `HTTP ${res.status}，稍后重试` }
  }
  const message = shorten(json?.error || json?.message || `HTTP ${res.status}`)
  if (res.status === 401 || /请先登录|未登录/.test(message)) return needsLogin("登录已过期，请重新登录")
  if (res.status === 409 || /已领|已签|明天再来|already/i.test(message)) {
    return { state: "done", message: "今日已签过" }
  }
  if (/暂停|未开启|未启用/.test(message)) return { state: "failed", message: "站点未启用签到功能" }
  return { state: "failed", message: `签到失败：${message}` }
}

function looksLikePerksStatus(result) {
  const { res, json } = result
  if (!res || res.status === 404 || !json || typeof json !== "object") return false
  if (json.checkin && typeof json.checkin === "object") return true
  return /请先登录/.test(String(json.error || json.message || ""))
}

function failureFromSub2ApiPerks(result) {
  const { res, json } = result
  const message = shorten(json?.error || json?.message || "")
  if (res.status === 401 || /请先登录|未登录/.test(message)) return needsLogin("登录已过期，请重新登录")
  if (res.status === 409 || /已签|已领|明天再来|already/i.test(message)) {
    return { state: "done", message: "今日已签过" }
  }
  if (message) return { state: "failed", message: `签到失败：${message}` }
  if (res.status === 429 || res.status >= 500) {
    return { state: "failed", transient: true, message: `HTTP ${res.status}，稍后重试` }
  }
  return { state: "failed", message: `签到失败：HTTP ${res.status}` }
}

async function checkinSub2ApiPerks(base, credential, ctx, statusOnly) {
  let headers = { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` }
  const failRefresh = (refreshed) => ({
    result: refreshed.transient
      ? { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` }
      : needsLogin(refreshed.error || "登录已过期，请重新登录"),
    credential,
  })
  const call = async (path, init = {}) => {
    const send = (nextHeaders) =>
      request(base, path, { ...init, headers: { ...nextHeaders, ...(init.headers || {}) } }, ctx)
    let result = await send(headers)
    if (result.networkError || result.res.status !== 401 || !credential.refreshToken) return result
    const refreshed = await refreshSub2Api(base, credential, ctx)
    if (!refreshed.ok) return { refreshFailed: refreshed }
    headers = { ...headers, Authorization: `Bearer ${credential.accessToken}` }
    result = await send(headers)
    return result
  }
  const statusResult = await call("/perks/api/status")
  if (statusResult.refreshFailed) return failRefresh(statusResult.refreshFailed)
  if (statusResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${statusResult.message}，稍后重试` },
      credential,
    }
  }
  if (!statusResult.res.ok || statusResult.json?.error) {
    return { result: failureFromSub2ApiPerks(statusResult), credential }
  }
  const data = statusResult.json && typeof statusResult.json === "object" ? statusResult.json : {}
  if (data.user?.banned === true) {
    return { result: { state: "failed", message: "账号已停用（同一人多账号）" }, credential }
  }
  const checkin = data.checkin && typeof data.checkin === "object" ? data.checkin : {}
  if (checkin.done === true) {
    const reward = formatSub2ApiReward(checkin.amount)
    return { result: { state: "done", message: "今日已签过", ...(reward ? { reward } : {}) }, credential }
  }
  if (statusOnly) return { result: { state: "pending", message: "今日尚未签到" }, credential }
  const postResult = await call("/perks/api/checkin", { method: "POST" })
  if (postResult.refreshFailed) return failRefresh(postResult.refreshFailed)
  if (postResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
      credential,
    }
  }
  if (postResult.res.ok && !postResult.json?.error) {
    const reward = formatSub2ApiReward(postResult.json?.amount)
    return {
      result: { state: "claimed", message: "签到成功", ...(reward ? { reward } : {}) },
      credential,
    }
  }
  return { result: failureFromSub2ApiPerks(postResult), credential }
}

async function checkinSub2ApiClaim(base, credential, ctx, statusOnly) {
  let headers = { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` }
  const failRefresh = (refreshed) => ({
    result: refreshed.transient
      ? { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` }
      : needsLogin(refreshed.error || "登录已过期，请重新登录"),
    credential,
  })
  const call = async (path, init = {}) => {
    const send = (nextHeaders) =>
      request(base, path, { ...init, headers: { ...nextHeaders, ...(init.headers || {}) } }, ctx)
    let result = await send(headers)
    if (result.networkError || result.res.status !== 401 || !credential.refreshToken) return result
    const refreshed = await refreshSub2Api(base, credential, ctx)
    if (!refreshed.ok) return { refreshFailed: refreshed }
    headers = { ...headers, Authorization: `Bearer ${credential.accessToken}` }
    result = await send(headers)
    return result
  }
  const statusResult = await call("/claim/api/status")
  if (statusResult.refreshFailed) return failRefresh(statusResult.refreshFailed)
  if (statusResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${statusResult.message}，稍后重试` },
      credential,
    }
  }
  if (!statusResult.res.ok || statusResult.json?.error) {
    return { result: failureFromSub2ApiClaim(statusResult), credential }
  }
  const data = statusResult.json && typeof statusResult.json === "object" ? statusResult.json : {}
  if (data.enabled === false) {
    return { result: { state: "failed", message: "站点未启用签到功能" }, credential }
  }
  if (data.claimed_today === true) {
    const reward = formatSub2ApiReward(data.claimed_amount)
    return { result: { state: "done", message: "今日已签过", ...(reward ? { reward } : {}) }, credential }
  }
  if (data.available !== undefined && data.available !== null && Number(data.available) < 0.01) {
    return { result: { state: "done", message: "余额已满，暂无可领取额度" }, credential }
  }
  if (statusOnly) return { result: { state: "pending", message: "今日尚未签到" }, credential }
  const postResult = await call("/claim/api/daily", { method: "POST" })
  if (postResult.refreshFailed) return failRefresh(postResult.refreshFailed)
  if (postResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
      credential,
    }
  }
  if (postResult.res.ok && !postResult.json?.error) {
    const reward = formatSub2ApiReward(postResult.json?.amount)
    return {
      result: { state: "claimed", message: "签到成功", ...(reward ? { reward } : {}) },
      credential,
    }
  }
  return { result: failureFromSub2ApiClaim(postResult), credential }
}

async function checkinSub2ApiPlugin(base, credential, ctx, statusOnly) {
  let headers = { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` }
  const failRefresh = (refreshed) => ({
    result: refreshed.transient
      ? { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` }
      : needsLogin(refreshed.error || "登录已过期，请重新登录"),
    credential,
  })
  const call = async (path, init = {}) => {
    const send = (nextHeaders) =>
      request(base, path, { ...init, headers: { ...nextHeaders, ...(init.headers || {}) } }, ctx)
    let result = await send(headers)
    if (result.networkError || result.res.status !== 401 || !credential.refreshToken) return result
    const refreshed = await refreshSub2Api(base, credential, ctx)
    if (!refreshed.ok) return { refreshFailed: refreshed }
    headers = { ...headers, Authorization: `Bearer ${credential.accessToken}` }
    result = await send(headers)
    return result
  }
  const statusResult = await call("/api/checkin/status")
  if (statusResult.refreshFailed) return failRefresh(statusResult.refreshFailed)
  if (statusResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${statusResult.message}，稍后重试` },
      credential,
    }
  }
  if (!statusResult.res.ok || !sub2ApiOk(statusResult.json)) {
    return { result: failureFromCheckinPlugin(statusResult), credential }
  }
  const data = sub2ApiData(statusResult.json)
  if (data.enabled === false) {
    return { result: { state: "failed", message: "站点未启用签到功能" }, credential }
  }
  if (data.checked_in === true) {
    const reward = formatSub2ApiReward(data.amount)
    return { result: { state: "done", message: "今日已签过", ...(reward ? { reward } : {}) }, credential }
  }
  if (data.can_checkin === false) {
    return { result: { state: "failed", message: "今日暂不可签到" }, credential }
  }
  if (statusOnly) return { result: { state: "pending", message: "今日尚未签到" }, credential }
  const postResult = await call("/api/checkin", { method: "POST" })
  if (postResult.refreshFailed) return failRefresh(postResult.refreshFailed)
  if (postResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
      credential,
    }
  }
  if (postResult.res.ok && sub2ApiOk(postResult.json)) {
    const postData = sub2ApiData(postResult.json)
    const reward = formatSub2ApiReward(postData.amount ?? postData.reward_amount ?? postData.reward)
    return {
      result: { state: "claimed", message: "签到成功", ...(reward ? { reward } : {}) },
      credential,
    }
  }
  return { result: failureFromCheckinPlugin(postResult), credential }
}

function formatSub2ApiReward(value) {
  const amount = Number(value)
  if (!Number.isFinite(amount) || amount <= 0) return undefined
  return `$${Math.abs(amount) >= 0.01 ? amount.toFixed(2) : amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`
}

function failureFromSub2Api(result) {
  const { res, json } = result
  if (res.status === 429 || res.status >= 500) {
    return { state: "failed", transient: true, message: `HTTP ${res.status}，稍后重试` }
  }
  if (res.status === 401 || res.status === 403 || isAuthFailure(res.status, json)) return needsLogin()
  const message = String(json?.message || json?.error?.message || `HTTP ${res.status}`)
  if (
    res.status === 409 ||
    String(json?.code || "") === "DAILY_CHECKIN_ALREADY_DONE" ||
    /already.*(checked|claimed)|已签到|今日已签/i.test(message)
  ) {
    return { state: "done", message: "今日已签过" }
  }
  if (isTurnstileMessage(message)) {
    return { state: "manual", message: "站点要求人机验证，请点「打开」网页签到，完成后自动同步" }
  }
  return { state: "failed", message: `签到失败：${shorten(message)}` }
}

async function probeSub2Api(origin, ctx = {}) {
  const base = cleanOrigin(origin)
  const settings = await request(base, "/api/v1/settings/public", { headers: { Accept: "application/json" } }, ctx)
  if (settings.networkError) return { status: "unreachable", message: settings.message }
  if (settings.res.status === 404) return { status: "unsupported", message: "未找到签到接口" }
  if (!settings.res.ok) return { status: "unreachable", message: `HTTP ${settings.res.status}` }
  const data = sub2ApiData(settings.json)
  const looksSub2Api =
    data &&
    typeof data === "object" &&
    typeof data.site_name === "string" &&
    "turnstile_enabled" in data &&
    ("version" in data || "registration_enabled" in data)
  if (!looksSub2Api) return { status: "unsupported", message: "未找到签到接口" }
  let checkinStyle = "standard"
  let checkin = await request(
    base,
    "/api/v1/checkin",
    { headers: { Accept: "application/json" } },
    ctx,
  )
  if (checkin.networkError) return { status: "unreachable", message: checkin.message }
  if (checkin.res.status === 404) {
    checkin = await request(
      base,
      "/api/v1/redeem/checkin",
      { headers: { Accept: "application/json" } },
      ctx,
    )
    if (checkin.networkError) return { status: "unreachable", message: checkin.message }
    if (checkin.res.status === 404) {
      checkin = await request(
        base,
        "/api/checkin/status",
        { headers: { Accept: "application/json" } },
        ctx,
      )
      if (checkin.networkError) return { status: "unreachable", message: checkin.message }
      if (checkin.res.status === 404) {
        checkin = await request(
          base,
          "/claim/api/status",
          { headers: { Accept: "application/json" } },
          ctx,
        )
        if (checkin.networkError) return { status: "unreachable", message: checkin.message }
        if (checkin.res.status >= 500) {
          return { status: "unreachable", message: `HTTP ${checkin.res.status}` }
        }
        if (looksLikeClaimStatus(checkin)) {
          checkinStyle = "claim"
        } else {
          checkin = await request(
            base,
            "/perks/api/status",
            { headers: { Accept: "application/json" } },
            ctx,
          )
          if (checkin.networkError) return { status: "unreachable", message: checkin.message }
          if (checkin.res.status >= 500) {
            return { status: "unreachable", message: `HTTP ${checkin.res.status}` }
          }
          if (!looksLikePerksStatus(checkin)) return { status: "unsupported", message: "未找到签到接口" }
          checkinStyle = "perks"
        }
      } else {
        checkinStyle = "plugin"
      }
    } else {
      checkinStyle = "redeem"
    }
  }
  if (checkin.res.status >= 500) return { status: "unreachable", message: `HTTP ${checkin.res.status}` }
  return {
    status: "supported",
    adapter: "sub2api",
    adapterName: "Sub2API",
    turnstile: parseBool(data.turnstile_enabled),
    message: "",
    meta: {
      systemName: data.site_name,
      version: typeof data.version === "string" ? data.version : "",
      quotaDisplayType: "USD",
      quotaPerUnit: 1,
      usdExchangeRate: 1,
      checkinStyle,
    },
  }
}

async function verifySub2Api(origin, raw, ctx = {}) {
  const credential = freshCopy(raw)
  const now = ctx.now ? ctx.now() : Date.now()
  credential.savedAt = now
  credential.mode = "sub2api"
  const session = sub2ApiSession(credential.localStorage)
  if (typeof raw?.accessToken === "string" && raw.accessToken) credential.accessToken = raw.accessToken
  if (typeof raw?.refreshToken === "string" && raw.refreshToken) credential.refreshToken = raw.refreshToken
  if (Number.isFinite(Number(raw?.accessExpiresAt)) && Number(raw?.accessExpiresAt) > 0) {
    credential.accessExpiresAt = Number(raw.accessExpiresAt)
  }
  if (!credential.accessToken) credential.accessToken = session.accessToken
  if (!credential.refreshToken) credential.refreshToken = session.refreshToken
  if (!credential.accessExpiresAt) credential.accessExpiresAt = session.accessExpiresAt
  if (!credential.userId && session.userId) credential.userId = session.userId
  if (!credential.accessToken && !credential.refreshToken) {
    return { ok: false, error: "未检测到有效的站点登录会话" }
  }
  if (!credential.accessToken || (credential.accessExpiresAt && credential.accessExpiresAt <= now + 60_000)) {
    const refreshed = await refreshSub2Api(origin, credential, ctx)
    if (!refreshed.ok) return refreshed
  }
  let profile = await sub2ApiProfile(origin, credential.accessToken, ctx)
  if (profile.networkError) return { ok: false, transient: true, error: `${profile.message}，请稍后重试` }
  if (profile.res.status === 401 && credential.refreshToken) {
    const refreshed = await refreshSub2Api(origin, credential, ctx)
    if (!refreshed.ok) return refreshed
    profile = await sub2ApiProfile(origin, credential.accessToken, ctx)
    if (profile.networkError) return { ok: false, transient: true, error: `${profile.message}，请稍后重试` }
  }
  if (profile.res.ok && sub2ApiOk(profile.json)) {
    const data = sub2ApiData(profile.json)
    const id = data?.user?.id ?? data?.id
    if (id !== undefined && id !== null && !credential.userId) credential.userId = String(id)
    return { ok: true, credential }
  }
  return { ok: false, error: "未检测到有效的站点登录会话" }
}

async function checkinSub2Api(origin, credentialInput, ctx = {}) {
  const base = cleanOrigin(origin)
  const probe = ctx.probe || {}
  const credential = structuredClone(credentialInput)
  if (credential.mode !== "sub2api") return { result: needsLogin("尚未登录，请先点「登录」"), credential }
  const nowMs = () => (ctx.now ? ctx.now() : Date.now())
  if (!credential.accessToken && !credential.refreshToken) {
    return { result: needsLogin("尚未登录，请先点「登录」"), credential }
  }
  const fresh =
    credential.accessToken &&
    (!credential.accessExpiresAt || credential.accessExpiresAt - nowMs() > 60_000)
  if (!fresh) {
    const refreshed = await refreshSub2Api(base, credential, ctx)
    if (!refreshed.ok) {
      return {
        result: refreshed.transient
          ? { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` }
          : needsLogin(refreshed.error || "登录已过期，请重新登录"),
        credential,
      }
    }
  }
  const checkinStyle = probe?.meta?.checkinStyle
  if (checkinStyle === "plugin") return checkinSub2ApiPlugin(base, credential, ctx, ctx.statusOnly === true)
  if (checkinStyle === "claim") return checkinSub2ApiClaim(base, credential, ctx, ctx.statusOnly === true)
  if (checkinStyle === "perks") return checkinSub2ApiPerks(base, credential, ctx, ctx.statusOnly === true)
  let headers = { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` }
  let style = checkinStyle === "redeem" ? "redeem" : "standard"
  const statusPath = () => (style === "redeem" ? "/api/v1/redeem/checkin" : "/api/v1/checkin")
  let getResult = await request(base, statusPath(), { headers }, ctx)
  if (getResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${getResult.message}，稍后重试` },
      credential,
    }
  }
  if (style === "standard" && getResult.res.status === 404) {
    style = "redeem"
    getResult = await request(base, statusPath(), { headers }, ctx)
    if (getResult.networkError) {
      return {
        result: { state: "failed", transient: true, message: `${getResult.message}，稍后重试` },
        credential,
      }
    }
  }
  if (getResult.res.status === 401 && credential.refreshToken) {
    const refreshed = await refreshSub2Api(base, credential, ctx)
    if (!refreshed.ok) {
      return {
        result: refreshed.transient
          ? { state: "failed", transient: true, message: `刷新登录态失败：${refreshed.error}` }
          : needsLogin(refreshed.error || "登录已过期，请重新登录"),
        credential,
      }
    }
    headers = { Accept: "application/json", Authorization: `Bearer ${credential.accessToken}` }
    getResult = await request(base, statusPath(), { headers }, ctx)
    if (getResult.networkError) {
      return {
        result: { state: "failed", transient: true, message: `${getResult.message}，稍后重试` },
        credential,
      }
    }
  }
  if (!getResult.res.ok || !sub2ApiOk(getResult.json)) {
    return { result: failureFromSub2Api(getResult), credential }
  }
  const data = sub2ApiData(getResult.json)
  if (data.enabled === false) {
    return { result: { state: "failed", message: "站点未启用签到功能" }, credential }
  }
  if (style === "redeem") {
    const checkedToday =
      data.checked_in_today === true || data.checked_in === true || data.daily_claimed === true
    if (checkedToday) {
      const reward = formatSub2ApiReward(data.reward_amount ?? data.reward)
      return { result: { state: "done", message: "今日已签过", ...(reward ? { reward } : {}) }, credential }
    }
    if (ctx.statusOnly) return { result: { state: "pending", message: "今日尚未签到" }, credential }
    const postResult = await request(
      base,
      "/api/v1/redeem/checkin",
      { method: "POST", headers },
      ctx,
    )
    if (postResult.networkError) {
      return {
        result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
        credential,
      }
    }
    if (postResult.res.ok && sub2ApiOk(postResult.json)) {
      const postData = sub2ApiData(postResult.json)
      const reward = formatSub2ApiReward(postData.reward_amount ?? postData.amount ?? postData.reward)
      return {
        result: { state: "claimed", message: "签到成功", ...(reward ? { reward } : {}) },
        credential,
      }
    }
    return { result: failureFromSub2Api(postResult), credential }
  }
  if (data.daily_claimed === true) {
    return { result: { state: "done", message: "今日已签过" }, credential }
  }
  if (data.can_claim !== true) {
    if (data.tokens_met === false) {
      return { result: { state: "failed", message: "今日活跃度未达标，暂不能签到" }, credential }
    }
    return { result: { state: "done", message: "今日已签过" }, credential }
  }
  if (ctx.statusOnly) return { result: { state: "pending", message: "今日尚未签到" }, credential }
  const postResult = await request(
    base,
    "/api/v1/checkin",
    { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" },
    ctx,
  )
  if (postResult.networkError) {
    return {
      result: { state: "failed", transient: true, message: `${postResult.message}，稍后重试` },
      credential,
    }
  }
  if (postResult.res.ok && sub2ApiOk(postResult.json)) {
    const postData = sub2ApiData(postResult.json)
    const reward = formatSub2ApiReward(postData.amount ?? postData.reward_amount ?? postData.reward)
    return {
      result: { state: "claimed", message: "签到成功", ...(reward ? { reward } : {}) },
      credential,
    }
  }
  return { result: failureFromSub2Api(postResult), credential }
}

async function checkinStatusSub2Api(origin, credentialInput, ctx = {}) {
  return checkinSub2Api(origin, credentialInput, { ...ctx, statusOnly: true })
}

export const sub2apiAdapter = {
  id: "sub2api",
  name: "Sub2API",
  loginUrl: (origin) => `${cleanOrigin(origin)}/login`,
  checkinUrl: (origin, probe) => {
    const style = probe?.meta?.checkinStyle
    const path =
      style === "plugin" ? "/checkin/" : style === "claim" ? "/claim/" : style === "perks" ? "/perks/" : "/dashboard"
    return `${cleanOrigin(origin)}${path}`
  },
  probe: probeSub2Api,
  verify: verifySub2Api,
  checkin: checkinSub2Api,
  checkinStatus: checkinStatusSub2Api,
}

export const adapters = [newApiAdapter, sub2apiAdapter]

export function adapterById(id) {
  return adapters.find((adapter) => adapter.id === id) || null
}

export function adapterOptions() {
  return adapters.map((adapter) => ({ id: adapter.id, name: adapter.name }))
}

export { REQUEST_TIMEOUT_MS, sleep }
