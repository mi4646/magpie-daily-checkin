// The local service behind the plugin page. Magpie's page frame is
// sandboxed (allow-scripts only), so it cannot fetch or open the system
// browser itself. The page navigates here instead, and this service serves
// the real UI and opens links through the OS protocol handler.
//
//   GET  /              the interface
//   GET  /api/links     the saved list
//   POST /api/links     save the list
//   POST /api/open      open all enabled links, or the ids in { ids }
//   GET  /api/health
//
// Loopback only. Writes and opens need the per-process token embedded in
// the interface HTML, and every request must carry this service's Host.
import { createServer, request } from "node:http"
import { execFile, spawn } from "node:child_process"
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { adapters } from "./lib/adapters.mjs"
import { createCheckinManager } from "./lib/checkin.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = join(HERE, "app")
const DEFAULT_PORT = 3497
const DEFAULT_GROUP = "公益站"
const MAX_BODY = 1024 * 1024
const OPEN_GAP_MS = 400
const TOKEN_HEADER = "x-daily-checkin-token"
// Magpie can start two plugin hosts at once (a temporary one while the real
// one starts), and a retired host may keep serving for minutes. Only one
// host may own the port; the others wait and take it when it frees.
const RETRY_MS = 100

// The repository ships with no personal provider list. Users import the
// provider sites they already configured in this machine's Magpie.
const DEFAULT_LINKS = []

export function magpieConfigDir(options = {}) {
  if (options.configDir) return resolve(options.configDir)
  const xdg = process.env.XDG_CONFIG_HOME
  return resolve(xdg && isAbsolute(xdg) ? xdg : join(homedir(), ".config"), "magpie")
}

export function linksPath(options = {}) {
  let dir = options.dataDir ? String(options.dataDir) : ""
  if (!dir) dir = join(magpieConfigDir(options), "daily-checkin")
  else if (!isAbsolute(dir)) dir = join(magpieConfigDir(options), dir)
  return join(resolve(dir), "links.json")
}

function providersPath(options = {}) {
  return join(magpieConfigDir(options), "providers.json")
}

// Gateway providers (e.g. custom "Gateways" group entries) carry no site URL
// in providers.json — their public API endpoint lives in plugin-providers.json.
function pluginProvidersPath(options = {}) {
  return join(magpieConfigDir(options), "plugin-providers.json")
}

// Only the public site origin: never read keys, models or account fields.
function providerSiteUrl(provider) {
  for (const key of ["chat", "anthropic", "gemini", "baseURL", "url"]) {
    const raw = provider?.[key]
    if (typeof raw !== "string") continue
    try {
      const url = new URL(raw)
      if (url.protocol === "https:" && url.hostname) return url.origin
    } catch {
      /* skip malformed entries */
    }
  }
  return ""
}

async function readProviders(options) {
  let file
  try {
    file = JSON.parse(await readFile(providersPath(options), "utf8"))
  } catch {
    return { providers: [], error: "找不到 Magpie 的 providers.json" }
  }
  // plugin-providers.json is optional; merge in gateway API origins and display names.
  let pluginProviders = []
  try {
    const pluginFile = JSON.parse(await readFile(pluginProvidersPath(options), "utf8"))
    if (Array.isArray(pluginFile)) pluginProviders = pluginFile
  } catch {
    /* no plugin providers */
  }
  const pluginApiOrigin = new Map()
  const pluginName = new Map()
  for (const entry of pluginProviders) {
    if (!entry || typeof entry !== "object") continue
    if (typeof entry.api === "string") {
      try {
        const url = new URL(entry.api)
        if (url.protocol === "https:" && url.hostname) pluginApiOrigin.set(entry.id, url.origin)
      } catch {
        /* skip malformed entries */
      }
    }
    if (typeof entry.name === "string" && entry.name) pluginName.set(entry.id, entry.name)
  }
  const list = Array.isArray(file?.providers) ? file.providers : []
  const byUrl = new Map()
  for (const provider of list) {
    if (provider?.hidden === true) continue
    const url = providerSiteUrl(provider) || pluginApiOrigin.get(provider?.id) || ""
    if (!url) continue
    const name = cleanText(provider.name, 80) || pluginName.get(provider?.id) || cleanText(provider.id, 80) || url
    const existing = byUrl.get(url)
    if (existing) {
      if (!existing.names.includes(name)) existing.names.push(name)
    } else {
      byUrl.set(url, {
        id: cleanText(provider.id, 80) || url,
        names: [name],
        url,
        off: provider.off === true,
      })
    }
  }
  const providers = [...byUrl.values()]
    .map((entry) => ({
      id: entry.id,
      name: entry.names.join(" / "),
      url: entry.url,
      off: entry.off,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"))
  return { providers }
}

function cleanText(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, max)
}

function cleanUrl(value) {
  const raw = cleanText(value, 2048)
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error("链接格式不正确")
  }
  if (url.protocol !== "https:") throw new Error("只允许 https:// 链接")
  if (url.username || url.password) throw new Error("链接不能包含账号或密码")
  if (!url.hostname) throw new Error("链接缺少域名")
  return url.href
}

const CHECKIN_MODES = new Set(["auto", "off", ...adapters.map((adapter) => adapter.id)])

function normalizeLink(raw) {
  if (!raw || typeof raw !== "object") throw new Error("条目格式不正确")
  const name = cleanText(raw.name, 80)
  if (!name) throw new Error("名称不能为空")
  const checkinMode =
    raw.checkinMode === undefined || raw.checkinMode === null || raw.checkinMode === ""
      ? "auto"
      : String(raw.checkinMode)
  if (!CHECKIN_MODES.has(checkinMode)) throw new Error("不支持的签到方式")
  return {
    id: cleanText(raw.id, 64) || randomUUID(),
    name,
    url: cleanUrl(raw.url),
    group: cleanText(raw.group, 40) || DEFAULT_GROUP,
    note: cleanText(raw.note, 200),
    enabled: raw.enabled !== false,
    checkinMode,
  }
}

export function normalizeState(input) {
  if (!input || typeof input !== "object" || !Array.isArray(input.links)) {
    throw new Error("清单格式不正确")
  }
  const ids = new Set()
  const links = input.links.slice(0, 200).map((raw) => {
    const link = normalizeLink(raw)
    if (ids.has(link.id)) link.id = randomUUID()
    ids.add(link.id)
    return link
  })
  const groups = []
  for (const raw of Array.isArray(input.groups) ? input.groups : []) {
    const name = cleanText(raw, 40)
    if (name && !groups.includes(name)) groups.push(name)
  }
  for (const link of links) {
    if (link.group && !groups.includes(link.group)) groups.push(link.group)
  }
  if (!groups.length) groups.push(DEFAULT_GROUP)
  return { version: 1, groups, links }
}

function defaultState() {
  return {
    version: 1,
    groups: [DEFAULT_GROUP],
    links: DEFAULT_LINKS.map((link) => ({ ...link })),
  }
}

async function saveState(options, state) {
  const file = linksPath(options)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`
  await writeFile(temporary, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
  await rename(temporary, file)
}

async function loadState(options) {
  const file = linksPath(options)
  try {
    return normalizeState(JSON.parse(await readFile(file, "utf8")))
  } catch (error) {
    if (error?.code !== "ENOENT") {
      // Keep a damaged file instead of silently replacing it.
      try {
        await rename(file, `${file}.broken-${new Date().toISOString().replace(/[:.]/g, "-")}`)
      } catch {
        /* the file may have vanished between read and rename */
      }
    }
    const seeded = defaultState()
    await saveState(options, seeded)
    return seeded
  }
}

async function readLinksForAuto(options) {
  try {
    return normalizeState(JSON.parse(await readFile(linksPath(options), "utf8"))).links
  } catch {
    return []
  }
}

const BUILD_FILES = ["app/index.html", "app/app.js", "app/style.css", "app/icon.svg"]

async function buildFingerprint() {
  const hash = createHash("sha1")
  const files = BUILD_FILES.slice()
  for (const dir of ["app/lib"]) {
    try {
      for (const name of (await readdir(join(HERE, dir))).sort()) {
        if (/\.m?js$/.test(name)) files.push(`${dir}/${name}`)
      }
    } catch {
      /* directory may be absent in partial installs */
    }
  }
  for (const rel of files) {
    try {
      const info = await stat(join(HERE, rel))
      hash.update(`${rel}:${info.size}:${info.mtimeMs}\n`)
    } catch {
      /* ignore missing optional file */
    }
  }
  return hash.digest("hex").slice(0, 16)
}

function openUrl(url) {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]]
  if (process.platform === "win32") {
    // Windows may wait on a cold browser's shell handoff; its exit code
    // doesn't tell whether the page opened.
    return new Promise((resolvePromise, reject) => {
      const child = spawn(command, args, { windowsHide: true, stdio: "ignore" })
      child.once("error", reject)
      child.once("spawn", () => {
        child.unref()
        resolvePromise()
      })
    })
  }
  return new Promise((resolvePromise, reject) => {
    execFile(command, args, { windowsHide: true, timeout: 15000 }, (error) =>
      error ? reject(error) : resolvePromise(),
    )
  })
}

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  })
  res.end(body)
}

function text(res, status, value) {
  const body = String(value)
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error("请求体过大")
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString("utf8")
}

const STATIC_FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["style.css", "text/css; charset=utf-8"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
}
// Serve any file inside these subdirectories of app/, so ES modules added by
// the frontend don't need to be registered one by one.
const STATIC_DIRS = ["lib", "modules"]
function staticEntry(pathname) {
  if (STATIC_FILES[pathname]) return STATIC_FILES[pathname]
  for (const dir of STATIC_DIRS) {
    const prefix = `/${dir}/`
    if (pathname.startsWith(prefix)) {
      const file = pathname.slice(prefix.length)
      if (!file || file.includes("..")) return null
      const ext = file.slice(file.lastIndexOf(".")).toLowerCase()
      const mime = {
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
        ".json": "application/json; charset=utf-8",
      }[ext]
      return mime ? [`${dir}/${file}`, mime] : null
    }
  }
  return null
}

export function createHandler({ token, options, port, checkin = null }) {
  const boot = randomUUID()
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`])
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`])
  const manager =
    checkin ||
    createCheckinManager({
      dataDir: dirname(linksPath(options)),
      options,
    })
  const hostOK = (req) => hosts.has(String(req.headers.host || "").toLowerCase())
  const originOK = (req) => {
    const origin = req.headers.origin
    return origin === undefined || origin === "null" || origins.has(origin)
  }
  const tokenOK = (req) => {
    const query = new URL(req.url ?? "/", "http://127.0.0.1").searchParams.get("k")
    const got = Buffer.from(String(req.headers[TOKEN_HEADER] || query || ""))
    const want = Buffer.from(token)
    return got.length === want.length && timingSafeEqual(got, want)
  }
  // The sandboxed frame's origin is the literal "null"; allow that one, and
  // only that one, to read responses. No credentials are involved.
  const cors = (req, res) => {
    const origin = req.headers.origin
    if (origin) {
      res.setHeader(
        "Access-Control-Allow-Origin",
        origin === "null" ? "null" : origins.has(origin) ? origin : "null",
      )
      res.setHeader("Vary", "Origin")
    }
  }

  return async function handle(req, res) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    res.setHeader("Cache-Control", "no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Referrer-Policy", "no-referrer")
    if (!hostOK(req) || !originOK(req)) return text(res, 403, "仅允许本机访问")
    cors(req, res)

    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
      res.setHeader("Access-Control-Allow-Headers", `content-type, ${TOKEN_HEADER}`)
      res.setHeader("Access-Control-Allow-Private-Network", "true")
      res.writeHead(204)
      return res.end()
    }

    try {
      if (url.pathname === "/api/health")
        return json(res, 200, { ok: true, app: "magpie-daily-checkin", build: await buildFingerprint(), boot })

      if (url.pathname === "/api/links") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method === "GET") return json(res, 200, await loadState(options))
        if (req.method === "POST") {
          const previous = await readLinksForAuto(options)
          const state = normalizeState(JSON.parse(await readBody(req)))
          await saveState(options, state)
          const previousById = new Map(previous.map((link) => [link.id, link]))
          for (const link of state.links) {
            const old = previousById.get(link.id)
            if (!old || old.url !== link.url || old.checkinMode !== link.checkinMode) {
              manager.probes.delete(link.id)
            }
          }
          await manager.pruneLinks(state.links)
          manager.kick(state.links)
          return json(res, 200, state)
        }
        return text(res, 405, "method not allowed")
      }

      if (url.pathname === "/api/checkin") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "GET") return text(res, 405, "method not allowed")
        const links = await readLinksForAuto(options)
        manager.kick(links)
        return json(res, 200, await manager.snapshot(links))
      }

      if (url.pathname === "/api/checkin/probe") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const links = await readLinksForAuto(options)
        const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : undefined
        const snapshot = await manager.probeLinks(links, { ids, force: body.force === true })
        manager.kick(links)
        return json(res, 200, snapshot)
      }

      if (url.pathname === "/api/checkin/run") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const links = await readLinksForAuto(options)
        const ids = Array.isArray(body.ids) ? body.ids : body.id ? [body.id] : undefined
        const result = await manager.runCheckin(links, ids, { auto: false, allowDisabled: false })
        return json(res, 200, result)
      }

      if (url.pathname === "/api/checkin/sync") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const links = await readLinksForAuto(options)
        return json(res, 200, await manager.syncManual(links))
      }

      if (url.pathname === "/api/checkin/settings") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const links = await readLinksForAuto(options)
        const input = body.schedule && typeof body.schedule === "object" ? body.schedule : body
        const snapshot = await manager.saveSettings(links, input)
        manager.kick(links)
        return json(res, 200, snapshot)
      }

      if (url.pathname === "/api/checkin/login") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const links = await readLinksForAuto(options)
        const link = links.find((item) => item.id === String(body.id || ""))
        if (!link) throw new Error("链接不存在")
        await manager.startLogin(link)
        return json(res, 200, await manager.snapshot(links))
      }

      if (url.pathname === "/api/checkin/login/cancel") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const cancelled = await manager.cancelLogin(String(body.id || ""))
        return json(res, 200, { ok: true, cancelled })
      }

      if (url.pathname === "/api/checkin/login/confirm") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const confirmed = await manager.confirmLogin(String(body.id || ""))
        return json(res, 200, { ok: true, confirmed })
      }

      if (url.pathname === "/api/checkin/credential/clear") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const links = await readLinksForAuto(options)
        const link = links.find((item) => item.id === String(body.id || ""))
        if (!link) throw new Error("链接不存在")
        return json(res, 200, await manager.clearCredential(link, links))
      }

      if (url.pathname === "/api/providers") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "GET") return text(res, 405, "method not allowed")
        return json(res, 200, await readProviders(options))
      }

      if (url.pathname === "/api/open") {
        if (!tokenOK(req)) return text(res, 403, "令牌无效")
        if (req.method !== "POST") return text(res, 405, "method not allowed")
        const body = JSON.parse((await readBody(req)) || "{}")
        const state = await loadState(options)
        const wanted = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null
        const selected = wanted
          ? state.links.filter((link) => wanted.has(link.id))
          : state.links.filter((link) => link.enabled)
        const opened = []
        const failed = []
        for (const link of selected) {
          const target = await manager.openUrlFor(link)
          try {
            await openUrl(target)
            opened.push({ id: link.id, name: link.name, url: target })
          } catch (error) {
            failed.push({
              id: link.id,
              name: link.name,
              url: target,
              error: String(error?.message || error),
            })
          }
          if (selected.length > 1) await sleep(OPEN_GAP_MS)
        }
        return json(res, 200, { opened, failed })
      }

      if (req.method !== "GET" && req.method !== "HEAD") return text(res, 405, "method not allowed")
      const entry = staticEntry(url.pathname)
      if (!entry) return text(res, 404, "not found")
      let body = await readFile(join(APP, entry[0]), "utf8")
      if (entry[0] === "index.html") body = body.replaceAll("__CHECKIN_TOKEN__", token)
      res.writeHead(200, {
        "Content-Type": entry[1],
        "Content-Length": Buffer.byteLength(body),
      })
      if (req.method === "HEAD") return res.end()
      return res.end(body)
    } catch (error) {
      return text(res, 400, String(error?.message || error))
    }
  }
}

// Whether another host already answers the page's port. The page can load
// from it while this host waits to take the port over.
function servesHealth(port) {
  return new Promise((resolvePromise) => {
    const req = request(
      { host: "127.0.0.1", port, path: "/api/health", timeout: 500 },
      (res) => {
        let body = ""
        res.setEncoding("utf8")
        res.on("data", (chunk) => {
          body += chunk
        })
        res.on("end", () => {
          let health = null
          try {
            health = JSON.parse(body)
          } catch {
            /* not this service */
          }
          resolvePromise(res.statusCode === 200 && health?.ok === true && health?.app === "magpie-daily-checkin")
        })
        res.on("aborted", () => resolvePromise(false))
        res.on("error", () => resolvePromise(false))
        res.on("close", () => {
          if (!res.complete) resolvePromise(false)
        })
      },
    )
    req.on("timeout", () => {
      req.destroy()
      resolvePromise(false)
    })
    req.on("error", () => resolvePromise(false))
    req.end()
  })
}

export function startService(options = {}) {
  const requested = Number(options.port)
  const port =
    Number.isInteger(requested) && requested > 0 && requested < 65536 ? requested : DEFAULT_PORT
  const retryMs = Number(options.retryMs) >= 0 ? Number(options.retryMs) : RETRY_MS
  const token = randomBytes(32).toString("hex")
  const checkinManager = createCheckinManager({
    dataDir: dirname(linksPath(options)),
    options,
    loadLinks: () => readLinksForAuto(options),
  })
  const server = createServer(createHandler({ token, options, port, checkin: checkinManager }))
  server.requestTimeout = 10 * 60_000
  return new Promise((resolvePromise) => {
    let tries = 0
    let owns = false
    let closed = false
    let resolved = false
    const resolve = (value) => {
      if (resolved) return
      resolved = true
      resolvePromise(value)
    }
    const close = () =>
      new Promise((done) => {
        closed = true
        checkinManager.stopScheduler()
        Promise.resolve(checkinManager.close())
          .catch(() => {})
          .finally(() => server.close(() => done()))
      })
    const attempt = () => {
      if (!closed) server.listen({ port, host: "127.0.0.1", exclusive: true })
    }
    server.on("listening", () => {
      owns = true
      const actual = server.address().port
      console.log(
        `[daily-checkin] listening on http://127.0.0.1:${actual}/, data ${linksPath(options)}`,
      )
      checkinManager.startScheduler()
      resolve({ server, port: actual, close })
    })
    server.on("error", async (error) => {
      if (owns) return
      if (error.code === "EADDRINUSE") {
        tries += 1
        // A host still serving the port is enough for the page: the plugin
        // loads, and this host takes the port over when that one stops.
        if (!resolved && (await servesHealth(port))) {
          resolve({ server, port, close, shared: true })
        }
        if (tries === 1 || tries % 120 === 0) {
          console.warn(
            `[daily-checkin] port ${port} is busy (another plugin host may be starting); retrying`,
          )
        }
        if (!closed) setTimeout(attempt, retryMs)
        return
      }
      console.error(`[daily-checkin] could not listen on 127.0.0.1:${port}: ${error.message}`)
      resolve(null)
    })
    attempt()
  })
}
