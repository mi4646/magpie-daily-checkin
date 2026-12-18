import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildBrowserArgs,
  defaultProfileDir,
  domainMatchesHost,
  extractExeFromCommand,
  findBrowserExecutables,
  parseDevToolsPort,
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
