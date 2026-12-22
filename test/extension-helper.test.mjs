import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

const CALLBACK = `http://127.0.0.1:3456/${"a".repeat(32)}`
const plain = (value) => JSON.parse(JSON.stringify(value))

async function loadBackground() {
  const code = await readFile(new URL("../extension/background.js", import.meta.url), "utf8")
  let listener = null
  const calls = []
  const chrome = {
    runtime: { onMessage: { addListener: (fn) => (listener = fn) } },
    tabs: { onRemoved: { addListener: () => {} } },
    cookies: { getAll: async () => [], set: async () => {} },
    debugger: {
      attach: async (...args) => calls.push(["attach", ...args]),
      sendCommand: async (...args) => calls.push(["sendCommand", ...args]),
      detach: async (...args) => calls.push(["detach", ...args]),
    },
  }
  const sandbox = {
    chrome,
    fetch: async () => ({ ok: true, json: async () => ({ cookies: [] }) }),
    setTimeout: (fn) => {
      fn()
      return 0
    },
    URL,
    console,
  }
  const { runInNewContext } = await import("node:vm")
  runInNewContext(code, sandbox)
  return { emit: (message, sender = { tab: { id: 1 } }) => listener(message, sender, () => {}), calls }
}

test("extension clicks the Turnstile checkbox once and detaches the debugger", async () => {
  const { emit, calls } = await loadBackground()
  emit({ type: "dk-turnstile-rect", rect: [8, 20.5, 130, 24] })
  emit({ type: "dk-turnstile-widget", callback: CALLBACK, rect: [300, 400, 300, 65] })
  emit({ type: "dk-turnstile-widget", callback: CALLBACK, rect: [300, 400, 300, 65] })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(plain(calls[0]), ["attach", { tabId: 1 }, "1.3"])
  assert.equal(calls.filter((call) => call[0] === "attach").length, 1)
  const input = calls.filter((call) => call[0] === "sendCommand")
  assert.equal(input.length, 3)
  assert.equal(input[0][1].tabId, 1)
  assert.equal(input[0][2], "Input.dispatchMouseEvent")
  assert.equal(input[0][3].type, "mouseMoved")
  assert.equal(input[0][3].x, 320)
  assert.equal(input[0][3].y, 432.5)
  assert.deepEqual(plain(input.map((call) => call[3].type)), ["mouseMoved", "mousePressed", "mouseReleased"])
  assert.deepEqual(plain(calls.at(-1)), ["detach", { tabId: 1 }])
})

test("extension ignores Turnstile widgets without a valid callback", async () => {
  const { emit, calls } = await loadBackground()
  emit({ type: "dk-turnstile-rect", rect: [8, 20.5, 130, 24] })
  emit({ type: "dk-turnstile-widget", callback: "https://evil.test/x", rect: [300, 400, 300, 65] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, 0)
})
