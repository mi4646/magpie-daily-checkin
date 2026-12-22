import { createServer } from "node:http"
import { randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  buildBrowserArgs,
  closeBrowserWindow,
  defaultProfileDir,
  findBrowserExecutables,
} from "./browser-login.mjs"
import { ensureChromeForTesting } from "./chrome-for-testing.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const EXTENSION_SOURCE = join(HERE, "..", "extension")
const EXTENSION_FILES = ["manifest.json", "background.js", "content.js"]
const EVENT_NAMES = new Set(["cookies", "ready", "clicked", "verify", "already", "not-found", "session-failed"])

function statKind(filePath) {
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : null
  } catch {
    return null
  }
}

export function ensureExtensionFolder(dataDir) {
  if (!dataDir) throw new Error("缺少数据目录")
  const target = join(dataDir, "extension")
  fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  for (const name of EXTENSION_FILES) {
    const content = fs.readFileSync(join(EXTENSION_SOURCE, name), "utf8")
    const file = join(target, name)
    let current = ""
    try {
      current = fs.readFileSync(file, "utf8")
    } catch {
      /* missing; write below */
    }
    if (current !== content) fs.writeFileSync(file, content, { mode: 0o600 })
  }
  return target
}

// Automation prefers the system Edge / Chromium so it uses a separate browser
// from the user's everyday Chrome. Chrome for Testing is only downloaded when
// no compatible system browser is available; branded Chrome ignores
// --load-extension, while Edge, Chromium and Chrome for Testing honor it.
export function findExtensionBrowserExecutable({
  browser = "",
  platform = process.platform,
  env = process.env,
  homedir = os.homedir(),
  stat = statKind,
} = {}) {
  const custom = typeof browser === "string" ? browser.trim().replace(/^"(.*)"$/, "$1").trim() : ""
  if (custom && stat(custom) === "file") return custom
  const candidates = []
  if (platform === "win32") {
    for (const root of [env["PROGRAMFILES(X86)"], env.PROGRAMFILES, env.LOCALAPPDATA].filter(Boolean)) {
      candidates.push(`${root}\\Microsoft\\Edge\\Application\\msedge.exe`)
    }
  } else if (platform === "darwin") {
    for (const root of ["/Applications", `${homedir}/Applications`]) {
      candidates.push(
        `${root}/Microsoft Edge.app/Contents/MacOS/Microsoft Edge`,
        `${root}/Chromium.app/Contents/MacOS/Chromium`,
        `${root}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      )
    }
  } else {
    candidates.push(
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
    )
  }
  return candidates.find((file) => stat(file) === "file") || ""
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function cleanCookies(list) {
  if (!Array.isArray(list)) return []
  const cookies = []
  for (const cookie of list.slice(0, 100)) {
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string") continue
    cookies.push({
      name: cookie.name,
      value: cookie.value,
      domain: typeof cookie.domain === "string" ? cookie.domain : "",
      path: typeof cookie.path === "string" ? cookie.path : "/",
    })
  }
  return cookies
}

export async function runTurnstileBrowserCheckin({
  origin,
  browser = "",
  profileDir = "",
  extensionDir = "",
  dataDir = "",
  extensionProfileRoot = "",
  getCookies = async () => [],
  checkStatus = async () => null,
  readyTimeoutMs = 20_000,
  clickTimeoutMs = 35_000,
  statusTimeoutMs = 20_000,
  verifyTimeoutMs = 120_000,
  pollMs = 1_000,
  log = () => {},
} = {}) {
  const custom = typeof browser === "string" ? browser.trim().replace(/^"(.*)"$/, "$1").trim() : ""
  let autoExecutable = custom && statKind(custom) === "file" ? custom : ""
  if (!autoExecutable && extensionDir) {
    autoExecutable = await findExtensionBrowserExecutable({ browser: "" })
  }
  if (!autoExecutable && extensionDir) {
    try {
      autoExecutable = await ensureChromeForTesting({
        dataDir: dataDir || dirname(extensionDir),
        log,
      })
    } catch (error) {
      log(`Chrome for Testing 准备失败：${error?.message || error}`)
    }
  }
  let executable = ""
  let userDataDir = ""
  let useBundledExtension = false
  if (autoExecutable && extensionDir) {
    executable = autoExecutable
    const parent = extensionProfileRoot || dirname(profileDir || defaultProfileDir())
    // A fresh profile each run avoids a previously loaded command-line
    // extension being left disabled on later launches.
    userDataDir = join(parent, `daily-checkin-extension-profile-${randomBytes(6).toString("hex")}`)
    useBundledExtension = true
  } else {
    const executables = await findBrowserExecutables({ browser })
    if (!executables.length) return { result: null, sawReady: false, reason: "未检测到可用的浏览器" }
    executable = executables[0]
    userDataDir = profileDir || defaultProfileDir()
  }
  fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 })

  const nonce = randomBytes(16).toString("hex")
  const events = []
  let reportedCookies = []
  const server = createServer((req, res) => {
    try {
      const pathname = new URL(req.url, "http://127.0.0.1").pathname
      const prefix = `/${nonce}/`
      if (!pathname.startsWith(prefix)) {
        res.writeHead(404)
        res.end()
        return
      }
      const event = pathname.slice(prefix.length)
      if (event === "session" && req.method === "GET") {
        if (req.headers["x-dk-extension"] !== "1") {
          res.writeHead(403)
          res.end()
          return
        }
        Promise.resolve(getCookies())
          .then((cookies) => {
            res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" })
            res.end(JSON.stringify({ cookies: Array.isArray(cookies) ? cookies : [] }))
          })
          .catch(() => {
            res.writeHead(500)
            res.end()
          })
        return
      }
      if (EVENT_NAMES.has(event) && req.method === "POST") {
        let body = ""
        req.setEncoding("utf8")
        req.on("data", (chunk) => {
          if (body.length < 400_000) body += chunk
        })
        req.on("end", () => {
          if (body) {
            try {
              const data = JSON.parse(body)
              if (Array.isArray(data?.cookies)) reportedCookies = cleanCookies(data.cookies)
            } catch {
              /* ignore malformed payload */
            }
          }
          events.push(event)
          res.writeHead(204)
          res.end()
        })
        req.on("error", () => {
          res.writeHead(400)
          res.end()
        })
        return
      }
      res.writeHead(404)
      res.end()
    } catch {
      res.writeHead(500)
      res.end()
    }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = server.address().port
  const callback = `http://127.0.0.1:${port}/${nonce}`
  const hash = new URLSearchParams({ "dk-auto": "1", "dk-cb": callback }).toString()
  const targetUrl = `${new URL(origin).origin}/#${hash}`
  // No debugger is attached: Cloudflare's Turnstile widget then runs like it
  // does in a normal browser. The bundled extension clicks the site's own
  // check-in button, and the plugin reads the result through the normal API.
  const baseArgs = buildBrowserArgs(executable, { userDataDir, url: targetUrl, remoteDebugging: false })
  const launchExtras = useBundledExtension
    ? [`--load-extension=${extensionDir}`, `--disable-extensions-except=${extensionDir}`]
    : []
  const args = launchExtras.length
    ? [...baseArgs.slice(0, -1), ...launchExtras, baseArgs[baseArgs.length - 1]]
    : baseArgs

  let child = null
  let exited = false
  let spawnError = null
  let sawReady = false
  let clicked = false

  const waitEvent = async (names, timeoutMs, shouldStop = () => false) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const hit = events.find((event) => names.includes(event))
      if (hit) return hit
      if (spawnError) return null
      if (shouldStop()) return null
      await sleep(100)
    }
    return null
  }
  const done = (outcome) => ({
    ...outcome,
    executable,
    profileDir: userDataDir,
    sawReady,
    cookies: reportedCookies,
  })

  try {
    log(`打开浏览器处理网页签到：${origin}`)
    child = spawn(executable, args, { stdio: "ignore", detached: false })
    child.once("error", (error) => {
      spawnError = error
    })
    child.once("exit", () => {
      exited = true
    })

    const first = await waitEvent(["ready", "session-failed", "not-found"], readyTimeoutMs, () => exited)
    if (!first) {
      const reason = spawnError
        ? `浏览器启动失败：${spawnError.message}`
        : exited
          ? "浏览器窗口已退出（请先关闭已打开的登录窗口）"
          : "未检测到内置辅助扩展响应"
      return done({ result: null, reason })
    }
    if (first === "session-failed") return done({ result: null, reason: "登录会话失效或注入失败，请重新登录" })
    if (first === "not-found") return done({ result: null, reason: "未在页面上找到签到按钮" })
    sawReady = true

    const second = await waitEvent(
      ["clicked", "already", "not-found", "session-failed"],
      clickTimeoutMs,
      () => exited,
    )
    if (!second) {
      return done({ result: null, reason: exited ? "浏览器窗口被关闭" : "等待页面签到按钮超时" })
    }
    if (second === "not-found") return done({ result: null, reason: "未在页面上找到签到按钮" })
    if (second === "session-failed") return done({ result: null, reason: "登录会话失效或注入失败，请重新登录" })
    clicked = true
    log("已点击网页签到，等待站点确认结果")

    let deadline = Date.now() + statusTimeoutMs
    let verifyDeadline = 0
    let lastStatus = null
    while (Date.now() < deadline) {
      if (!verifyDeadline && events.includes("verify")) {
        // Interactive Turnstile cannot be clicked reliably from a helper
        // extension; keep the window open so the user can tick the checkbox.
        verifyDeadline = Date.now() + verifyTimeoutMs
        if (verifyDeadline > deadline) deadline = verifyDeadline
        log("站点要求完成人机验证，请在浏览器窗口中勾选验证")
      }
      try {
        lastStatus = await checkStatus({ cookies: reportedCookies })
      } catch (error) {
        log(`读取网页签到状态失败：${error?.message || error}`)
      }
      if (lastStatus?.state === "done" || lastStatus?.state === "claimed") {
        return done({ result: lastStatus, reason: "" })
      }
      if (exited) break
      await sleep(pollMs)
    }
    const reason = exited
      ? "浏览器窗口提前关闭"
      : verifyDeadline
        ? "站点要求完成人机验证，未在浏览器窗口中完成验证"
        : "等待站点签到结果超时"
    return done({ result: null, reason })
  } catch (error) {
    return done({ result: null, reason: error?.message || String(error) })
  } finally {
    try {
      if (child && !exited) await closeBrowserWindow(child, () => exited)
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections?.()
    })
    await sleep(300)
    if (useBundledExtension) {
      try {
        fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
      } catch {
        /* best effort: profile lives under the plugin data directory */
      }
    }
  }
}
