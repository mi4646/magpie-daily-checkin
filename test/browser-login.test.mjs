import test from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildBrowserArgs,
  defaultProfileDir,
  domainMatchesHost,
  extractExeFromCommand,
  findBrowserExecutables,
  parseDevToolsPort,
  readProfileLocalStorage,
} from "../lib/browser-login.mjs"
import { ensureExtensionFolder, findExtensionBrowserExecutable } from "../lib/turnstile-browser.mjs"

test("profile directory is dedicated and platform aware", () => {
  assert.equal(
    defaultProfileDir({ platform: "win32", env: { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" }, homedir: "C:\\Users\\u" }),
    "C:\\Users\\u\\AppData\\Local\\magpie\\daily-checkin-browser-profile",
  )
  assert.equal(
    defaultProfileDir({ platform: "linux", env: { XDG_CONFIG_HOME: "/tmp/cfg" }, homedir: "/home/u" }),
    "/tmp/cfg/magpie/daily-checkin-browser-profile",
  )
})

test("domain matching accepts host and subdomain cookies only", () => {
  assert.equal(domainMatchesHost(".happycoding.xyz", "happycoding.xyz"), true)
  assert.equal(domainMatchesHost("happycoding.xyz", "www.happycoding.xyz"), true)
  assert.equal(domainMatchesHost("evilhappycoding.xyz", "happycoding.xyz"), false)
  assert.equal(domainMatchesHost("", "happycoding.xyz"), false)
})

test("browser helpers parse DevTools ports, commands and args", () => {
  assert.equal(parseDevToolsPort("9222\n/devtools/browser/x\n"), 9222)
  assert.equal(parseDevToolsPort("not-a-port"), null)
  assert.equal(extractExeFromCommand('"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" -- "%1"'), "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe")
  assert.equal(extractExeFromCommand("C:\\x\\msedge.exe --foo"), "C:\\x\\msedge.exe")
  const args = buildBrowserArgs("C:\\x\\chrome.exe", {
    userDataDir: "C:\\profile",
    url: "https://site.test/login",
    platform: "win32",
    stat: () => null,
  })
  assert.ok(args.includes("--user-data-dir=C:\\profile"))
  assert.ok(args.includes("--remote-debugging-port=0"))
  assert.equal(args[args.length - 1], "https://site.test/login")

  const loginArgs = buildBrowserArgs("C:\\x\\chrome.exe", {
    userDataDir: "C:\\profile",
    url: "https://site.test/login",
    platform: "win32",
    stat: () => null,
    remoteDebugging: false,
  })
  assert.equal(loginArgs.includes("--remote-debugging-port=0"), false)
  assert.equal(loginArgs[loginArgs.length - 1], "https://site.test/login")

  const captureArgs = buildBrowserArgs("C:\\x\\chrome.exe", {
    userDataDir: "C:\\profile",
    url: "about:blank",
    platform: "win32",
    stat: () => null,
    remoteDebugging: true,
    headless: true,
  })
  assert.ok(captureArgs.includes("--headless=new"))
  assert.ok(captureArgs.includes("--remote-debugging-port=0"))
})

test("ensureExtensionFolder copies the unpacked MV3 extension into the data directory", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "checkin-ext-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const target = ensureExtensionFolder(dir)
  assert.equal(target, join(dir, "extension"))
  const manifest = JSON.parse(await readFile(join(target, "manifest.json"), "utf8"))
  assert.equal(manifest.manifest_version, 3)
  assert.equal(manifest.permissions.includes("cookies"), true)
  assert.match(await readFile(join(target, "content.js"), "utf8"), /dk-auto/)
  assert.match(await readFile(join(target, "background.js"), "utf8"), /dk-start/)
})

test("extension browser discovery finds Edge or Chromium and honors a custom browser", () => {
  assert.equal(
    findExtensionBrowserExecutable({
      browser: "C:\\Chromium\\chrome.exe",
      platform: "win32",
      env: {},
      homedir: "C:\\Users\\x",
      stat: (file) => (file === "C:\\Chromium\\chrome.exe" ? "file" : null),
    }),
    "C:\\Chromium\\chrome.exe",
  )
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  assert.equal(
    findExtensionBrowserExecutable({
      platform: "win32",
      env: { "PROGRAMFILES(X86)": "C:\\Program Files (x86)" },
      homedir: "C:\\Users\\x",
      stat: (file) => (file === edge ? "file" : null),
    }),
    edge,
  )
  assert.equal(
    findExtensionBrowserExecutable({
      platform: "linux",
      env: {},
      homedir: "/home/x",
      stat: (file) => (file === "/usr/bin/chromium" ? "file" : null),
    }),
    "/usr/bin/chromium",
  )
  assert.equal(
    findExtensionBrowserExecutable({ platform: "linux", env: {}, homedir: "/home/x", stat: () => null }),
    "",
  )
})

test("Windows browser discovery prefers Edge over the default Chrome", async () => {
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  const found = await findBrowserExecutables({
    platform: "win32",
    env: { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)" },
    homedir: "C:\\Users\\u",
    stat: (file) => (file === edge || file === chrome ? "file" : null),
    defaultBrowser: async () => `"${chrome}" -- "%1"`,
  })
  assert.equal(found[0], edge)
})

test("browser discovery prefers a custom executable and skips absent files", async () => {
  const found = await findBrowserExecutables({
    browser: "/opt/chrome",
    platform: "linux",
    env: { DISPLAY: ":0" },
    homedir: "/home/u",
    stat: (file) => (file === "/opt/chrome" ? "file" : null),
    defaultBrowser: async () => null,
  })
  assert.deepEqual(found, ["/opt/chrome"])

  const discovered = await findBrowserExecutables({
    platform: "darwin",
    env: {},
    homedir: "/Users/u",
    stat: (file) => (file === "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ? "file" : null),
    defaultBrowser: async () => null,
  })
  assert.deepEqual(discovered, ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"])

  await assert.rejects(
    () =>
      findBrowserExecutables({
        browser: "/missing/chrome",
        platform: "linux",
        env: { DISPLAY: ":0" },
        homedir: "/home/u",
        stat: () => null,
        defaultBrowser: async () => null,
      }),
    /指定的浏览器路径不存在/,
  )
})

test("profile localStorage fallback recovers entries past a corrupted LevelDB log record", async (t) => {
  const crc32cMasked = (buffer) => {
    let crc = 0xffffffff
    for (const byte of buffer) {
      crc ^= byte
      for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 1 ? 0x82f63b78 ^ (crc >>> 1) : crc >>> 1
      }
    }
    crc = (crc ^ 0xffffffff) >>> 0
    return ((((crc >>> 15) | (crc << 17)) >>> 0) + 0xa282ead8) >>> 0
  }
  const varint = (value) => {
    const parts = []
    let rest = value
    do {
      let byte = rest & 0x7f
      rest = Math.floor(rest / 128)
      if (rest) byte |= 0x80
      parts.push(byte)
    } while (rest)
    return Buffer.from(parts)
  }
  const logRecord = (payload, type = 1) => {
    const checked = Buffer.concat([Buffer.from([type]), payload])
    const header = Buffer.alloc(7)
    header.writeUInt32LE(crc32cMasked(checked), 0)
    header.writeUInt16LE(payload.length, 4)
    header[6] = type
    return Buffer.concat([header, payload])
  }
  const putEntry = (key, value) => {
    const keyBuffer = Buffer.from(key, "latin1")
    if (value === null) return Buffer.concat([Buffer.from([0]), varint(keyBuffer.length), keyBuffer])
    const encoded = Buffer.concat([Buffer.from([1]), Buffer.from(value, "latin1")])
    return Buffer.concat([Buffer.from([1]), varint(keyBuffer.length), keyBuffer, varint(encoded.length), encoded])
  }
  const writeBatch = (entries) => {
    const header = Buffer.alloc(12)
    header.writeUInt32LE(entries.length, 8)
    return Buffer.concat([header, ...entries])
  }

  const dir = await mkdtemp(join(tmpdir(), "checkin-profile-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const leveldb = join(dir, "Default", "Local Storage", "leveldb")
  await mkdir(leveldb, { recursive: true })
  const origin = "https://site.test"
  const key = (name) => `_${origin}\x00\x01${name}`
  const first = writeBatch([
    putEntry(key("auth_token"), "old-token"),
    putEntry(key("refresh_token"), "r".repeat(67)),
  ])
  const second = writeBatch([
    putEntry(key("auth_token"), "new-token"),
    putEntry(key("token_expires_at"), "1798093874052"),
    putEntry(key("auth_user"), JSON.stringify({ id: 42 })),
    putEntry("_https://other.test\x00\x01auth_token", "other-token"),
  ])
  const split = Math.floor(second.length / 2)
  const corrupt = Buffer.from([0xff, 0xff, 0xff, 0xff, 0x40, 0x00, 0x01, 0xde, 0xad, 0xbe, 0xef])
  await writeFile(
    join(leveldb, "000078.log"),
    Buffer.concat([
      logRecord(first),
      corrupt,
      logRecord(second.subarray(0, split), 2),
      logRecord(second.subarray(split), 4),
    ]),
  )

  const items = readProfileLocalStorage(dir, origin)
  assert.equal(items.auth_token, "new-token")
  assert.equal(items.token_expires_at, "1798093874052")
  assert.equal(items.auth_user, JSON.stringify({ id: 42 }))
  assert.equal(items.refresh_token, "r".repeat(67))
  assert.equal(readProfileLocalStorage(dir, "https://other.test").auth_token, "other-token")
})
