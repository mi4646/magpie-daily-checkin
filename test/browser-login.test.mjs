import test from "node:test"
import assert from "node:assert/strict"
import {
  buildBrowserArgs,
  defaultProfileDir,
  domainMatchesHost,
  extractExeFromCommand,
  filterAuthStorage,
  findBrowserExecutables,
  parseDevToolsPort,
} from "../lib/browser-login.mjs"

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

test("auth storage filter keeps only auth-like keys and bounds values", () => {
  assert.deepEqual(
    filterAuthStorage({
      auth_token: "abc",
      refresh_token: "def",
      theme: "dark",
      "new-api:auth-session": "1",
      huge: "x".repeat(10_000),
    }),
    { auth_token: "abc", refresh_token: "def", "new-api:auth-session": "1" },
  )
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
