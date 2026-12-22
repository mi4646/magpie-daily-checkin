import test from "node:test"
import assert from "node:assert/strict"
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runTurnstileBrowserCheckin } from "../lib/turnstile-browser.mjs"

async function fakeBrowser(dir, events) {
  const file = join(dir, "fake-browser.mjs")
  const lines = events.map((event) => `post(${JSON.stringify(event)})`).join("; ")
  await writeFile(
    file,
    `#!/usr/bin/env node
const url = new URL(process.argv.at(-1))
const callback = new URLSearchParams(url.hash.slice(1)).get("dk-cb")
const post = (event) => fetch(callback + "/" + event, { method: "POST", body: "{}" })
setTimeout(() => { ${lines} }, 20)
setInterval(() => {}, 1000)
`,
  )
  await chmod(file, 0o755)
  return file
}

test("interactive Turnstile verification keeps the browser open until the user finishes", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "turnstile-browser-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const browser = await fakeBrowser(dir, ["ready", "clicked", "verify"])
  let verifySeenAt = 0
  const started = Date.now()
  const run = await runTurnstileBrowserCheckin({
    origin: "https://site.test",
    browser,
    extensionDir: dir,
    extensionProfileRoot: dir,
    getCookies: async () => [],
    checkStatus: async () =>
      verifySeenAt && Date.now() - verifySeenAt >= 250 ? { state: "done" } : { state: "pending" },
    readyTimeoutMs: 1000,
    clickTimeoutMs: 1000,
    statusTimeoutMs: 100,
    verifyTimeoutMs: 1000,
    pollMs: 20,
    log: (message) => {
      if (message.includes("人机验证")) verifySeenAt = Date.now()
    },
  })
  assert.equal(run.result?.state, "done")
  assert.ok(Date.now() - started >= 250)
})

test("interactive Turnstile verification reports the human check on timeout", { skip: process.platform === "win32" }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "turnstile-browser-verify-timeout-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const browser = await fakeBrowser(dir, ["ready", "clicked", "verify"])
  const run = await runTurnstileBrowserCheckin({
    origin: "https://site.test",
    browser,
    extensionDir: dir,
    extensionProfileRoot: dir,
    getCookies: async () => [],
    checkStatus: async () => ({ state: "pending" }),
    readyTimeoutMs: 1000,
    clickTimeoutMs: 1000,
    statusTimeoutMs: 100,
    verifyTimeoutMs: 250,
    pollMs: 20,
  })
  assert.equal(run.result, null)
  assert.match(run.reason, /人机验证/)
})
