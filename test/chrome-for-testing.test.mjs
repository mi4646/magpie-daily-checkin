import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  CHROME_FOR_TESTING_MANIFEST_URL,
  chromeForTestingPlatform,
  ensureChromeForTesting,
  extractChromeZip,
  findChromeForTestingExecutable,
  grantChromeWindowsAccess,
} from "../lib/chrome-for-testing.mjs"

function relativeExecutable(platform = process.platform) {
  if (platform === "win32") return join("chrome-win64", "chrome.exe")
  if (platform === "darwin") {
    return join(
      "chrome-mac-arm64",
      "Google Chrome for Testing.app",
      "Contents",
      "MacOS",
      "Google Chrome for Testing",
    )
  }
  return join("chrome-linux64", "chrome")
}

test("Chrome for Testing platform mapping and executable lookup", () => {
  assert.equal(chromeForTestingPlatform({ platform: "win32", arch: "x64" }), "win64")
  assert.equal(chromeForTestingPlatform({ platform: "win32", arch: "ia32" }), "win32")
  assert.equal(chromeForTestingPlatform({ platform: "darwin", arch: "arm64" }), "mac-arm64")
  assert.equal(chromeForTestingPlatform({ platform: "darwin", arch: "x64" }), "mac-x64")
  assert.equal(chromeForTestingPlatform({ platform: "linux", arch: "x64" }), "linux64")
  assert.equal(chromeForTestingPlatform({ platform: "linux", arch: "arm64" }), "linux-arm64")
  assert.equal(chromeForTestingPlatform({ platform: "freebsd", arch: "x64" }), "")

  const winExe = "C:\\data\\chrome-for-testing\\chrome-win64\\chrome.exe"
  assert.equal(
    findChromeForTestingExecutable("C:\\data\\chrome-for-testing", {
      platform: "win32",
      stat: (file) => (file === winExe ? "file" : null),
    }),
    winExe,
  )
  assert.equal(
    findChromeForTestingExecutable("C:\\data\\chrome-for-testing", {
      platform: "win32",
      stat: () => null,
    }),
    "",
  )
})

test("Windows Chrome for Testing gets AppContainer read access", async () => {
  const calls = []
  await grantChromeWindowsAccess("C:\\cft", {
    run: async (command, args) => {
      calls.push({ command, args })
    },
  })
  assert.equal(calls[0].command, "icacls.exe")
  assert.equal(calls[0].args[0], "C:\\cft")
  assert.ok(calls[0].args.includes("*S-1-15-2-1:(OI)(CI)(RX)"))
  assert.ok(calls[0].args.includes("/T"))
})

test("extractChromeZip picks tar on Windows with PowerShell fallback and unzip elsewhere", async (t) => {
  const dest = await mkdtemp(join(tmpdir(), "checkin-cft-extract-"))
  t.after(() => rm(dest, { recursive: true, force: true }))

  const winCalls = []
  await extractChromeZip("/tmp/cft.zip", dest, {
    platform: "win32",
    run: async (command, args) => {
      winCalls.push({ command, args })
    },
  })
  assert.equal(winCalls[0].command, "tar.exe")
  assert.deepEqual(winCalls[0].args.slice(0, 3), ["-xf", "/tmp/cft.zip", "-C"])

  const fallbackCalls = []
  await extractChromeZip("/tmp/cft.zip", dest, {
    platform: "win32",
    run: async (command, args) => {
      fallbackCalls.push({ command, args })
      if (fallbackCalls.length === 1) {
        const error = new Error("missing")
        error.code = "ENOENT"
        throw error
      }
    },
  })
  assert.equal(fallbackCalls[0].command, "tar.exe")
  assert.equal(fallbackCalls[1].command, "powershell.exe")
  assert.match(fallbackCalls[1].args.join(" "), /Expand-Archive/)

  const unixCalls = []
  await extractChromeZip("/tmp/cft.zip", dest, {
    platform: "linux",
    run: async (command, args) => {
      unixCalls.push({ command, args })
    },
  })
  assert.equal(unixCalls[0].command, "unzip")
  assert.deepEqual(unixCalls[0].args.slice(0, 2), ["-q", "-o"])
})

test("ensureChromeForTesting downloads, extracts and reuses the cached browser", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-cft-"))
  t.after(() => rm(dir, { recursive: true, force: true }))

  const platformKey = chromeForTestingPlatform()
  const executableRelative = relativeExecutable()
  const zipUrl = `https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/${platformKey}/chrome-${platformKey}.zip`
  const fetchCalls = []
  let extractedBytes = 0
  const fetchImpl = async (url) => {
    fetchCalls.push(url)
    if (url === CHROME_FOR_TESTING_MANIFEST_URL) {
      return new Response(
        JSON.stringify({
          channels: {
            Stable: {
              version: "159.0.8154.112",
              downloads: { chrome: [{ platform: platformKey, url: zipUrl }] },
            },
          },
        }),
        { status: 200 },
      )
    }
    if (url === zipUrl) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })
    throw new Error(`unexpected ${url}`)
  }
  const extractArchive = async (zipPath, destination) => {
    extractedBytes = (await readFile(zipPath)).length
    const executable = join(destination, executableRelative)
    await mkdir(dirname(executable), { recursive: true })
    await writeFile(executable, "binary")
  }
  const logs = []
  const executable = await ensureChromeForTesting({
    dataDir: dir,
    fetchImpl,
    extractArchive,
    log: (message) => logs.push(message),
  })
  assert.equal(executable, join(dir, "chrome-for-testing", executableRelative))
  assert.equal(existsSync(executable), true)
  assert.equal(extractedBytes, 4)
  assert.equal(fetchCalls.length, 2)
  assert.equal((await readFile(join(dir, "chrome-for-testing", ".version"), "utf8")).trim(), "159.0.8154.112")
  assert.ok(logs.some((line) => line.includes("下载完成")))
  assert.equal(existsSync(join(dir, "chrome-for-testing.zip")), false)

  const cached = await ensureChromeForTesting({
    dataDir: dir,
    fetchImpl: async () => {
      throw new Error("network should not be used")
    },
  })
  assert.equal(cached, executable)
})

test("ensureChromeForTesting rejects a download outside the Chrome for Testing bucket", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-cft-bad-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const fetchImpl = async () =>
    new Response(
      JSON.stringify({
        channels: {
          Stable: {
            version: "159.0.8154.112",
            downloads: {
              chrome: [{ platform: chromeForTestingPlatform(), url: "https://evil.example/chrome.zip" }],
            },
          },
        },
      }),
      { status: 200 },
    )
  await assert.rejects(
    () => ensureChromeForTesting({ dataDir: dir, fetchImpl }),
    /下载地址异常/,
  )
  assert.equal(existsSync(join(dir, "chrome-for-testing")), false)
})
