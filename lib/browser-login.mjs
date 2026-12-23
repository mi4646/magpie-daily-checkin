// Browser login capture adapted from magpie-emrank-plugin (MIT License,
// Copyright (c) 2026 magpie-emrank-plugin contributors).
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { execFile, spawn } from "node:child_process"

const WIN_BROWSER_FILES = ["chrome.exe", "msedge.exe", "brave.exe", "vivaldi.exe", "chromium.exe"]
const POSIX_BROWSER_FILES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
  "microsoft-edge",
  "microsoft-edge-stable",
  "brave-browser",
]
const DEFAULT_WIN_BROWSER_RE = /^(chrome|msedge|brave|vivaldi|chromium)\.exe$/i
const MAC_APP_BUNDLES = [
  ["Google Chrome.app", "Google Chrome"],
  ["Microsoft Edge.app", "Microsoft Edge"],
  ["Brave Browser.app", "Brave Browser"],
  ["Arc.app", "Arc"],
  ["Chromium.app", "Chromium"],
  ["Vivaldi.app", "Vivaldi"],
  ["Helium.app", "Helium"],
  ["Google Chrome Canary.app", "Google Chrome Canary"],
]
const LINUX_PATHS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/microsoft-edge",
  "/usr/bin/microsoft-edge-stable",
  "/usr/bin/brave-browser",
  "/snap/bin/chromium",
]

export const NO_BROWSER_MESSAGE =
  "未检测到可用的 Chromium 内核浏览器（Chrome / Edge / Brave / Arc / Chromium）。可安装任一浏览器，或在插件选项中配置 browser 为浏览器可执行文件完整路径。"
export const NO_DISPLAY_MESSAGE =
  "当前 Linux 环境未检测到图形界面（DISPLAY / WAYLAND_DISPLAY 为空），无法弹出登录窗口。"

function statKind(filePath) {
  try {
    const st = fs.statSync(filePath)
    if (st.isDirectory()) return "dir"
    if (st.isFile()) return "file"
    return null
  } catch {
    return null
  }
}

export function defaultProfileDir({ platform = process.platform, env = process.env, homedir = os.homedir() } = {}) {
  if (platform === "win32" && env.LOCALAPPDATA) {
    return path.win32.join(env.LOCALAPPDATA, "magpie", "daily-checkin-browser-profile")
  }
  const configBase = env.XDG_CONFIG_HOME || path.join(homedir, ".config")
  return path.join(configBase, "magpie", "daily-checkin-browser-profile")
}

const WINDOWS_DEFAULT_BROWSER_PROBE = String.raw`
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$choice = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction SilentlyContinue
if ($choice.ProgId) {
  $command = Get-ItemProperty ('Registry::HKEY_CLASSES_ROOT\' + $choice.ProgId + '\shell\open\command') -ErrorAction SilentlyContinue
  if ($command -and $command.'(default)') { $command.'(default)' }
}
`

function queryWindowsDefaultBrowser() {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_DEFAULT_BROWSER_PROBE],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
      (err, stdout) => resolve(err ? null : String(stdout || "").trim() || null),
    )
  })
}

export function extractExeFromCommand(command) {
  const text = String(command ?? "").trim()
  const quoted = /^"([^"]+\.exe)"/i.exec(text)
  if (quoted) return quoted[1]
  return /^(.+?\.exe)(?:\s|$)/i.exec(text)?.[1]?.trim() || null
}

export async function findBrowserExecutables({
  browser,
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
  stat = statKind,
  defaultBrowser = queryWindowsDefaultBrowser,
} = {}) {
  const p = platform === "win32" ? path.win32 : path.posix
  const custom = [browser]
    .map((value) => (typeof value === "string" ? value.trim().replace(/^"(.*)"$/, "$1").trim() : ""))
    .find(Boolean)
  if (custom) {
    const kind = stat(custom)
    if (kind === "file") return [custom]
    if (kind === "dir") {
      if (/\.app$/i.test(custom)) {
        const appName = p.basename(custom).replace(/\.app$/i, "")
        const macBin = p.join(custom, "Contents", "MacOS", appName)
        if (stat(macBin) === "file") return [macBin]
      }
      const candidates = (platform === "win32" ? WIN_BROWSER_FILES : POSIX_BROWSER_FILES).map((name) =>
        p.join(custom, name),
      )
      const hit = candidates.find((file) => stat(file) === "file")
      if (hit) return [hit]
      throw new Error(`指定的浏览器目录中未找到可执行文件：${custom}`)
    }
    throw new Error(`指定的浏览器路径不存在：${custom}`)
  }

  if (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY) {
    throw new Error(NO_DISPLAY_MESSAGE)
  }

  const candidates = []
  if (platform === "darwin") {
    for (const root of ["/Applications", p.join(homedir, "Applications")]) {
      for (const [bundleName, binName] of MAC_APP_BUNDLES) {
        candidates.push(p.join(root, bundleName, "Contents", "MacOS", binName))
      }
    }
  } else if (platform === "win32") {
    // Prefer Edge so plugin windows use a different browser from the user's
    // everyday Chrome window.
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean)
    const browserPaths = [
      ["Microsoft", "Edge", "Application", "msedge.exe"],
      ["Google", "Chrome", "Application", "chrome.exe"],
      ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"],
      ["Vivaldi", "Application", "vivaldi.exe"],
      ["Chromium", "Application", "chromium.exe"],
    ]
    for (const parts of browserPaths) {
      for (const root of roots) candidates.push(p.join(root, ...parts))
    }
    const fromDefault = extractExeFromCommand(await defaultBrowser())
    if (fromDefault && DEFAULT_WIN_BROWSER_RE.test(p.basename(fromDefault))) candidates.push(fromDefault)
  } else {
    candidates.push(...LINUX_PATHS)
  }
  return [...new Set(candidates)].filter((file) => stat(file) === "file")
}

export function buildBrowserArgs(
  executable,
  { userDataDir, url, platform = process.platform, stat = statKind, remoteDebugging = true, headless = false },
) {
  const p = platform === "win32" ? path.win32 : path.posix
  const isPortableChromePlus =
    platform === "win32" &&
    ["chrome++.ini", "version.dll"].some((marker) => stat(p.join(p.dirname(executable), marker)) === "file")
  return [
    ...(isPortableChromePlus ? ["--portable"] : []),
    ...(headless ? ["--headless=new"] : []),
    `--user-data-dir=${userDataDir}`,
    ...(remoteDebugging ? ["--remote-debugging-port=0"] : []),
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate",
    "--new-window",
    url,
  ]
}

export function parseDevToolsPort(content) {
  const port = Number(String(content || "").split(/\r?\n/)[0])
  return Number.isInteger(port) && port > 0 ? port : null
}

export function domainMatchesHost(cookieDomain, targetHost) {
  const cleanDomain = String(cookieDomain || "")
    .trim()
    .replace(/^\./, "")
    .toLowerCase()
  const cleanHost = String(targetHost || "").trim().toLowerCase()
  if (!cleanDomain || !cleanHost) return false
  return cleanDomain === cleanHost || cleanHost.endsWith(`.${cleanDomain}`)
}

function extractHostCookies(cookies, targetHost) {
  const list = Array.isArray(cookies) ? cookies : []
  return list
    .filter((cookie) => cookie && cookie.name && cookie.value !== undefined && cookie.value !== null)
    .filter((cookie) => domainMatchesHost(cookie.domain, targetHost))
    .map((cookie) => ({
      name: String(cookie.name),
      value: String(cookie.value),
      domain: String(cookie.domain || targetHost),
      path: String(cookie.path || "/"),
    }))
    .sort((a, b) => `${a.name}:${a.path}`.localeCompare(`${b.name}:${b.path}`))
}

async function openCdpSession(port, signal, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  let wsUrl = null
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("登录已取消")
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2_500) })
      if (res.ok) {
        const targets = await res.json()
        const page = Array.isArray(targets)
          ? targets.find((target) => target.type === "page" && target.webSocketDebuggerUrl)
          : null
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl
          break
        }
      }
    } catch {
      /* wait for DevTools endpoint */
    }
    await new Promise((resolve) => setTimeout(resolve, 350))
  }
  if (!wsUrl) throw new Error("无法连接浏览器的调试目标，请关闭重试。")

  const ws = new WebSocket(wsUrl)
  let seq = 0
  const pending = new Map()
  ws.addEventListener("message", (event) => {
    try {
      const msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data))
      if (msg.id && pending.has(msg.id)) {
        const handler = pending.get(msg.id)
        pending.delete(msg.id)
        handler(msg)
      }
    } catch {
      /* ignore malformed CDP event */
    }
  })
  ws.addEventListener("close", () => {
    for (const [, handler] of pending) handler({ error: { message: "浏览器窗口已关闭" } })
    pending.clear()
  })
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true })
    ws.addEventListener("error", () => reject(new Error("无法连接到浏览器调试 WebSocket")), { once: true })
  })
  return {
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) {
          reject(new Error("浏览器连接已断开"))
          return
        }
        const id = ++seq
        pending.set(id, (msg) =>
          msg.error ? reject(new Error(msg.error.message || "CDP 错误")) : resolve(msg.result),
        )
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    close() {
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    },
  }
}

function clearProfileLocks(userDataDir) {
  for (const staleFile of ["DevToolsActivePort", "SingletonLock", "SingletonCookie", "SingletonSocket"]) {
    try {
      fs.rmSync(path.join(userDataDir, staleFile), { force: true })
    } catch {
      /* ignore */
    }
  }
}

function waitForDevToolsPort(userDataDir, { signal, timeoutMs = 25_000, isExited = () => false, getSpawnError = () => null }) {
  return new Promise((resolve, reject) => {
    const portFile = path.join(userDataDir, "DevToolsActivePort")
    const deadline = Date.now() + timeoutMs
    const poll = () => {
      if (signal?.aborted) return reject(new Error("登录已取消"))
      const spawnError = getSpawnError()
      if (spawnError) return reject(new Error(`浏览器启动失败：${spawnError.message}`))
      if (isExited()) return reject(new Error("浏览器窗口在就绪前已退出，请重试。"))
      let port = null
      try {
        port = parseDevToolsPort(fs.readFileSync(portFile, "utf8"))
      } catch {
        /* not written yet */
      }
      if (port) return resolve(port)
      if (Date.now() > deadline) return reject(new Error("未获取到浏览器调试端口，请关闭重试。"))
      setTimeout(poll, 250)
    }
    poll()
  })
}

const LEVELDB_LOG_BLOCK = 32768
const CRC32C_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let value = i
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0x82f63b78 ^ (value >>> 1) : value >>> 1
    }
    table[i] = value >>> 0
  }
  return table
})()

function maskedCrc32c(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC32C_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  crc = (crc ^ 0xffffffff) >>> 0
  return ((((crc >>> 15) | (crc << 17)) >>> 0) + 0xa282ead8) >>> 0
}

function readVarint(buffer, start) {
  let value = 0
  let shift = 0
  let pos = start
  while (pos < buffer.length && shift <= 28) {
    const byte = buffer[pos]
    pos += 1
    value += (byte & 0x7f) * 2 ** shift
    if ((byte & 0x80) === 0) return { value, next: pos }
    shift += 7
  }
  return null
}

// Reassembles intact LevelDB log records even when the log has been corrupted
// mid-file and Chromium's own recovery drops everything after the bad record.
function scanLevelDbLog(data) {
  const batches = []
  let pending = null
  let pos = 0
  while (pos + 7 <= data.length) {
    const blockOffset = pos % LEVELDB_LOG_BLOCK
    if (blockOffset + 7 > LEVELDB_LOG_BLOCK) {
      pos += LEVELDB_LOG_BLOCK - blockOffset
      continue
    }
    const length = data.readUInt16LE(pos + 4)
    const type = data[pos + 6]
    if (
      type >= 1 &&
      type <= 4 &&
      length > 0 &&
      blockOffset + 7 + length <= LEVELDB_LOG_BLOCK &&
      pos + 7 + length <= data.length
    ) {
      const body = data.subarray(pos + 7, pos + 7 + length)
      const crcInput = Buffer.concat([Buffer.from([type]), body])
      if (maskedCrc32c(crcInput) === data.readUInt32LE(pos)) {
        if (type === 1) {
          batches.push(body)
          pending = null
        } else if (type === 2) {
          pending = [body]
        } else if (type === 3) {
          if (pending) pending.push(body)
        } else if (type === 4 && pending) {
          pending.push(body)
          batches.push(Buffer.concat(pending))
          pending = null
        }
        pos += 7 + length
        continue
      }
    }
    pos += 1
  }
  return batches
}

function applyLocalStorageBatch(batch, keyPrefix, items) {
  if (batch.length < 12) return
  const count = batch.readUInt32LE(8)
  let pos = 12
  for (let i = 0; i < count && pos < batch.length; i += 1) {
    const op = batch[pos]
    pos += 1
    if (op !== 0 && op !== 1) return
    const keyLength = readVarint(batch, pos)
    if (!keyLength) return
    pos = keyLength.next
    if (pos + keyLength.value > batch.length) return
    const key = batch.subarray(pos, pos + keyLength.value)
    pos += keyLength.value
    const isTarget = key.length >= keyPrefix.length && key.subarray(0, keyPrefix.length).equals(keyPrefix)
    const name = isTarget ? key.subarray(keyPrefix.length).toString("utf8") : ""
    if (op === 0) {
      if (isTarget) delete items[name]
      continue
    }
    const valueLength = readVarint(batch, pos)
    if (!valueLength) return
    pos = valueLength.next
    if (pos + valueLength.value > batch.length) return
    const raw = batch.subarray(pos, pos + valueLength.value)
    pos += valueLength.value
    if (!isTarget || raw.length < 1) continue
    items[name] = raw[0] === 0 ? raw.subarray(1).toString("utf16le") : raw.subarray(1).toString("latin1")
  }
}

export function readProfileLocalStorage(profileDir, origin) {
  let target = ""
  try {
    target = new URL(origin).origin
  } catch {
    return {}
  }
  const dir = path.join(profileDir, "Default", "Local Storage", "leveldb")
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return {}
  }
  const files = names
    .filter((name) => /\.log$/i.test(name))
    .map((name) => {
      const file = path.join(dir, name)
      let mtime = 0
      try {
        mtime = fs.statSync(file).mtimeMs
      } catch {
        /* skip vanished log */
      }
      return { name, file, mtime }
    })
    .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name))
  const keyPrefix = Buffer.from(`_${target}\0\x01`, "latin1")
  const items = {}
  for (const entry of files) {
    let data
    try {
      data = fs.readFileSync(entry.file)
    } catch {
      continue
    }
    for (const batch of scanLevelDbLog(data)) applyLocalStorageBatch(batch, keyPrefix, items)
  }
  return items
}

async function captureHostCookies({
  executable,
  userDataDir,
  targetHost,
  signal,
  readLocalStorage = false,
  origin = "",
}) {
  clearProfileLocks(userDataDir)
  let child = null
  let cdp = null
  let exited = false
  let spawnError = null
  const capture = new Promise((resolve, reject) => {
    child = spawn(
      executable,
      buildBrowserArgs(executable, { userDataDir, url: "about:blank", remoteDebugging: true, headless: true }),
      { stdio: "ignore", detached: false },
    )
    child.once("error", (error) => {
      spawnError = error
    })
    child.once("exit", () => {
      exited = true
    })
    resolve()
  })
  await capture
  try {
    const port = await waitForDevToolsPort(userDataDir, {
      signal,
      isExited: () => exited,
      getSpawnError: () => spawnError,
    })
    cdp = await openCdpSession(port, signal)
    await cdp.send("Network.enable").catch(() => {})
    let localStorage = null
    if (readLocalStorage) {
      const targetOrigin = new URL(origin || `https://${targetHost}`).origin
      await cdp.send("Page.enable").catch(() => {})
      await cdp.send("Emulation.setScriptExecutionDisabled", { value: true }).catch(() => {})
      await cdp.send("Page.navigate", { url: targetOrigin }).catch(() => {})
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        if (signal?.aborted) break
        try {
          const result = await cdp.send("Runtime.evaluate", {
            expression:
              '(() => { try { const items = {}; for (let i = 0; i < localStorage.length; i += 1) { const key = localStorage.key(i); if (key) items[key] = localStorage.getItem(key) } return JSON.stringify({ origin: location.origin, items }) } catch { return "" } })()',
            returnByValue: true,
          })
          const raw = result?.result?.value
          if (typeof raw === "string" && raw) {
            const page = JSON.parse(raw)
            if (page?.origin === targetOrigin) {
              localStorage = page.items && typeof page.items === "object" ? page.items : {}
              break
            }
          }
        } catch {
          /* navigation not ready yet */
        }
        await new Promise((resolve) => setTimeout(resolve, 350))
      }
      localStorage = localStorage || {}
      if (!Object.keys(localStorage).length) {
        const recovered = readProfileLocalStorage(userDataDir, targetOrigin)
        if (Object.keys(recovered).length) localStorage = recovered
      }
    }
    const result = await cdp.send("Network.getAllCookies")
    const cookies = extractHostCookies(result?.cookies, targetHost)
    return readLocalStorage ? { cookies, localStorage } : cookies
  } finally {
    if (cdp) {
      try {
        await Promise.race([
          cdp.send("Browser.close").catch(() => {}),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ])
      } catch {
        /* ignore */
      }
      try {
        cdp.close()
      } catch {
        /* ignore */
      }
    }
    if (child && !exited) {
      const closed = await waitUntil(() => exited, 2000)
      if (!closed) {
        try {
          child.kill()
        } catch {
          /* ignore */
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

function waitUntil(check, timeoutMs, stepMs = 100) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs
    const tick = () => {
      if (check()) return resolve(true)
      if (Date.now() >= deadline) return resolve(false)
      setTimeout(tick, stepMs)
    }
    tick()
  })
}

export async function closeBrowserWindow(child, isExited) {
  if (isExited()) return
  if (process.platform === "win32" && child.pid) {
    await new Promise((resolve) => {
      execFile(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-Process -Id ${Number(child.pid)}).CloseMainWindow() | Out-Null`,
        ],
        { windowsHide: true, timeout: 8_000 },
        () => resolve(),
      )
    })
    if (await waitUntil(isExited, 4_000)) return
    await new Promise((resolve) => {
      execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => resolve())
    })
  } else {
    try {
      child.kill("SIGTERM")
    } catch {
      /* ignore */
    }
    if (await waitUntil(isExited, 4_000)) return
    try {
      child.kill("SIGKILL")
    } catch {
      /* ignore */
    }
  }
  await waitUntil(isExited, 2_000)
}

export async function startSiteLogin({
  origin,
  loginUrl,
  verify,
  profileDir,
  browser,
  timeoutMs = 5 * 60_000,
  log = () => {},
} = {}) {
  const targetUrl = loginUrl || `${new URL(origin).origin}/login`
  const targetHost = new URL(origin).hostname.toLowerCase()
  const executables = await findBrowserExecutables({ browser })
  if (!executables.length) throw new Error(NO_BROWSER_MESSAGE)
  const executable = executables[0]
  const userDataDir = profileDir || defaultProfileDir()
  fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 })
  clearProfileLocks(userDataDir)

  const abortController = new AbortController()
  const { signal } = abortController
  let child = null
  let childExited = false
  let spawnError = null
  let cleanedUp = false
  let confirmRequested = false

  const cleanup = async () => {
    if (cleanedUp) return
    cleanedUp = true
    try {
      if (child && !childExited) child.kill()
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }

  log(`启动登录窗口：${executable}`)
  const startedAt = Date.now()
  child = spawn(executable, buildBrowserArgs(executable, { userDataDir, url: targetUrl, remoteDebugging: false }), {
    stdio: "ignore",
    detached: false,
  })
  child.on("error", (error) => {
    spawnError = error
  })
  child.on("exit", () => {
    childExited = true
  })

  const waitForLogin = (async () => {
    try {
      // The login window runs without a debugger attached: Cloudflare treats
      // any attached DevTools session as automation and never lets a human pass.
      const elapsed = await new Promise((resolve, reject) => {
        const deadline = Date.now() + timeoutMs
        const poll = () => {
          if (signal.aborted) return reject(new Error("登录已取消"))
          if (spawnError) return reject(new Error(`浏览器启动失败：${spawnError.message}`))
          if (childExited || confirmRequested) return resolve(Date.now() - startedAt)
          if (Date.now() > deadline) return reject(new Error("等待登录超时（5 分钟），请重试。"))
          setTimeout(poll, 250)
        }
        poll()
      })
      if (signal.aborted) throw new Error("登录已取消")
      if (!childExited) {
        log("正在关闭登录窗口")
        await closeBrowserWindow(child, () => childExited)
      }
      if (signal.aborted) throw new Error("登录已取消")
      await new Promise((resolve) => setTimeout(resolve, 500))
      log("登录窗口已关闭，正在读取登录状态")
      const cookies = await captureHostCookies({ executable, userDataDir, targetHost, signal })
      let storedCookies = cookies
      let localStorage = {}
      let verified = cookies.length ? await verify({ cookies, localStorage }) : null
      if (!verified?.ok) {
        try {
          const session = await captureHostCookies({
            executable,
            userDataDir,
            targetHost,
            signal,
            readLocalStorage: true,
            origin: new URL(origin).origin,
          })
          if (Array.isArray(session?.cookies) && session.cookies.length) storedCookies = session.cookies
          localStorage = session?.localStorage || {}
        } catch {
          /* fall through to the original error */
        }
        if (Object.keys(localStorage).length || !verified) {
          verified = await verify({ cookies: storedCookies, localStorage })
        }
      }
      if (!storedCookies.length && !Object.keys(localStorage).length) {
        throw new Error(
          confirmRequested
            ? "没有检测到登录会话，请确认已在浏览器中登录成功后重试。"
            : elapsed < 2_000
              ? "浏览器窗口刚打开就关闭了；如果已有登录窗口开着，请先关掉它再重试。"
              : "没有检测到登录会话，请完成登录后再关闭窗口。",
        )
      }
      if (!verified?.ok || !verified.credential) {
        throw new Error(verified?.error || "没有检测到有效的登录会话，请重新登录。")
      }
      return { credential: verified.credential }
    } finally {
      await cleanup()
    }
  })()
  waitForLogin.catch(() => {})

  return {
    loginUrl: targetUrl,
    profileDir: userDataDir,
    promise: waitForLogin,
    confirm() {
      confirmRequested = true
    },
    async abort() {
      abortController.abort()
      await cleanup()
    },
  }
}
