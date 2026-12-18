import fs from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

const execFileAsync = promisify(execFile)
const CHROME_DIR_NAME = "chrome-for-testing"
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000
const EXTRACT_TIMEOUT_MS = 5 * 60_000

export const CHROME_FOR_TESTING_MANIFEST_URL =
  "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json"
const DOWNLOAD_URL_PREFIX = "https://storage.googleapis.com/chrome-for-testing-public/"

function statKind(filePath) {
  try {
    const stat = fs.statSync(filePath)
    return stat.isFile() ? "file" : stat.isDirectory() ? "dir" : null
  } catch {
    return null
  }
}

export function chromeForTestingPlatform({ platform = process.platform, arch = process.arch } = {}) {
  if (platform === "win32") return arch === "ia32" ? "win32" : "win64"
  if (platform === "darwin") return arch === "arm64" ? "mac-arm64" : "mac-x64"
  if (platform === "linux") return arch === "arm64" ? "linux-arm64" : "linux64"
  return ""
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

export function findChromeForTestingExecutable(root, { platform = process.platform, stat = statKind } = {}) {
  if (!root) return ""
  const candidates = []
  if (platform === "win32") {
    candidates.push("chrome-win64/chrome.exe", "chrome-win32/chrome.exe", "chrome.exe")
  } else if (platform === "darwin") {
    for (const bundle of ["chrome-mac-arm64", "chrome-mac-x64"]) {
      candidates.push(`${bundle}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`)
    }
  } else {
    candidates.push("chrome-linux64/chrome", "chrome-linux-arm64/chrome", "chrome")
  }
  const p = platform === "win32" ? path.win32 : path.posix
  for (const relative of candidates) {
    const file = p.join(root, ...relative.split("/"))
    if (stat(file) === "file") return file
  }
  const wanted = platform === "win32" ? "chrome.exe" : platform === "darwin" ? "Google Chrome for Testing" : "chrome"
  const queue = [{ dir: root, depth: 0 }]
  while (queue.length) {
    const { dir, depth } = queue.shift()
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isFile() && entry.name === wanted) return full
      if (entry.isDirectory() && depth < 5) queue.push({ dir: full, depth: depth + 1 })
    }
  }
  return ""
}

async function fetchManifest(fetchImpl, manifestUrl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 60_000)
  try {
    const response = await fetchImpl(manifestUrl, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function downloadFile(url, destination, fetchImpl) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    if (!response.body) throw new Error("响应为空")
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(destination))
  } finally {
    clearTimeout(timer)
  }
}

export async function extractChromeZip(
  zipPath,
  destination,
  { platform = process.platform, run = execFileAsync } = {},
) {  fs.mkdirSync(destination, { recursive: true })
  if (platform === "win32") {
    try {
      await run("tar.exe", ["-xf", zipPath, "-C", destination], {
        windowsHide: true,
        timeout: EXTRACT_TIMEOUT_MS,
      })
      return
    } catch (error) {
      if (error?.code !== "ENOENT") throw error
    }
    await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `Expand-Archive -LiteralPath ${psQuote(zipPath)} -DestinationPath ${psQuote(destination)} -Force`,
      ],
      { windowsHide: true, timeout: EXTRACT_TIMEOUT_MS },
    )
    return
  }
  await run("unzip", ["-q", "-o", zipPath, "-d", destination], { timeout: EXTRACT_TIMEOUT_MS })
}

export async function grantChromeWindowsAccess(root, { run = execFileAsync } = {}) {
  // Chrome's Windows sandbox runs in an AppContainer, which cannot read a
  // per-user download directory unless ALL APPLICATION PACKAGES has access.
  await run("icacls.exe", [root, "/grant", "*S-1-15-2-1:(OI)(CI)(RX)", "/T", "/Q"], {
    windowsHide: true,
    timeout: 120_000,
  })
}

export async function ensureChromeForTesting({
  dataDir,
  platform = process.platform,
  arch = process.arch,
  fetchImpl = globalThis.fetch,
  extractArchive = extractChromeZip,
  grantAccess = grantChromeWindowsAccess,
  manifestUrl = CHROME_FOR_TESTING_MANIFEST_URL,
  log = () => {},
} = {}) {
  if (!dataDir) throw new Error("缺少数据目录")
  const root = path.join(dataDir, CHROME_DIR_NAME)
  const cached = findChromeForTestingExecutable(root, { platform })
  if (cached) {
    if (platform === "win32" && !fs.existsSync(path.join(root, ".acl-ok"))) {
      try {
        await grantAccess(root)
        fs.writeFileSync(path.join(root, ".acl-ok"), "1\n", { mode: 0o600 })
      } catch (error) {
        log(`Chrome for Testing 权限修复失败：${error?.message || error}`)
      }
    }
    return cached
  }

  if (typeof fetchImpl !== "function") throw new Error("当前环境不支持下载 Chrome for Testing")
  const platformKey = chromeForTestingPlatform({ platform, arch })
  if (!platformKey) throw new Error(`不支持自动下载 Chrome for Testing：${platform}/${arch}`)

  log("首次使用网页自动签到，正在获取 Chrome for Testing 下载信息…")
  const manifest = await fetchManifest(fetchImpl, manifestUrl)
  const stable = manifest?.channels?.Stable
  const version = typeof stable?.version === "string" ? stable.version : ""
  const downloads = Array.isArray(stable?.downloads?.chrome) ? stable.downloads.chrome : []
  const target = downloads.find((entry) => entry?.platform === platformKey)
  const url = typeof target?.url === "string" ? target.url : ""
  if (!version || !url) throw new Error(`Chrome for Testing 没有适用于 ${platformKey} 的下载`)
  if (!url.startsWith(DOWNLOAD_URL_PREFIX) || !url.endsWith(".zip")) {
    throw new Error("Chrome for Testing 下载地址异常")
  }

  const parent = path.dirname(root)
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
  const token = randomBytes(6).toString("hex")
  const zipPath = path.join(parent, `${CHROME_DIR_NAME}-${token}.zip`)
  const tempDir = path.join(parent, `${CHROME_DIR_NAME}-${token}-extract`)
  try {
    log(`正在下载 Chrome for Testing ${version}（约 220MB，仅首次需要）…`)
    await downloadFile(url, zipPath, fetchImpl)
    log(`Chrome for Testing ${version} 下载完成，正在解压…`)
    fs.mkdirSync(tempDir, { recursive: true, mode: 0o700 })
    await extractArchive(zipPath, tempDir, { platform })
    const extracted = findChromeForTestingExecutable(tempDir, { platform })
    if (!extracted) throw new Error("Chrome for Testing 解压后未找到可执行文件")
    if (platform === "win32") await grantAccess(tempDir)
    const relative = path.relative(tempDir, extracted)
    fs.rmSync(root, { recursive: true, force: true })
    fs.renameSync(tempDir, root)
    const executable = path.join(root, relative)
    if (platform !== "win32") {
      try {
        fs.chmodSync(executable, 0o755)
      } catch {
        /* best effort */
      }
    }
    try {
      fs.writeFileSync(path.join(root, ".version"), `${version}\n`, { mode: 0o600 })
      if (platform === "win32") fs.writeFileSync(path.join(root, ".acl-ok"), "1\n", { mode: 0o600 })
    } catch {
      /* non-fatal */
    }
    log(`Chrome for Testing ${version} 已就绪`)
    return executable
  } finally {
    try {
      fs.rmSync(zipPath, { force: true })
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}
