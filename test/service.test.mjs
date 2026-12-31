import test from "node:test"
import assert from "node:assert/strict"
import { createServer as createHttpServer, request } from "node:http"
import { createServer } from "node:net"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { createHandler, startService } from "../service.mjs"

function freePort() {
  return new Promise((resolve) => {
    const probe = createServer()
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

function waitForServer(server, port) {
  return new Promise((resolve) => server.listen(port, "127.0.0.1", resolve))
}

function fetchHealth(port) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path: "/api/health" }, (res) => {
      let body = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => (body += chunk))
      res.on("end", () => resolve(JSON.parse(body)))
    })
    req.on("error", reject)
    req.end()
  })
}

test("a non-Windows URL helper failure is reported as failed", async (t) => {
  if (process.platform === "win32") return t.skip("uses the non-Windows xdg-open helper")
  const dir = await mkdtemp(join(tmpdir(), "daily-checkin-open-"))
  const helperName = process.platform === "darwin" ? "open" : "xdg-open"
  const helper = join(dir, helperName)
  const dataDir = join(dir, "data")
  const originalPath = process.env.PATH
  await mkdir(dataDir)
  await writeFile(helper, "#!/bin/sh\nexit 4\n")
  await chmod(helper, 0o755)
  await writeFile(
    join(dataDir, "links.json"),
    JSON.stringify({
      version: 1,
      groups: ["Test"],
      links: [{ id: "a", name: "Test", url: "https://example.com/", group: "Test", enabled: true }],
    }),
  )
  process.env.PATH = `${dir}${delimiter}${originalPath || ""}`
  const token = "test-token"
  const port = await freePort()
  const server = createHttpServer(createHandler({ token, options: { dataDir }, port }))
  try {
    await waitForServer(server, port)
    const response = await fetch(`http://127.0.0.1:${port}/api/open?k=${token}`, {
      method: "POST",
      body: JSON.stringify({ ids: ["a"] }),
      headers: { "Content-Type": "text/plain" },
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.deepEqual(result.opened, [])
    assert.equal(result.failed[0].id, "a")
    assert.match(result.failed[0].error, new RegExp(`Command failed: ${helperName}`))
  } finally {
    await new Promise((resolve) => server.close(resolve))
    process.env.PATH = originalPath
    await rm(dir, { recursive: true, force: true })
  }
})

test("a service waits for a busy port and takes it when the holder stops", async () => {
  const port = await freePort()
  const blocker = createServer()
  await new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve))
  const started = startService({ port, retryMs: 50 })
  setTimeout(() => blocker.close(), 300)

  const handle = await started
  assert.ok(handle)
  assert.equal(handle.port, port)
  await handle.close()
})

test("a service retries after the health response is interrupted", async () => {
  const port = await freePort()
  const blocker = createHttpServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.write('{"ok":true,')
    setTimeout(() => blocker.closeAllConnections(), 20)
  })
  await new Promise((resolve) => blocker.listen(port, "127.0.0.1", resolve))
  const started = startService({ port, retryMs: 50 })
  setTimeout(() => blocker.close(), 100)
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("service did not retry after the health response was interrupted")),
      1000,
    )
  })

  const handle = await Promise.race([started, timeout])
  clearTimeout(timer)
  assert.ok(handle)
  assert.equal((await fetchHealth(port)).app, "magpie-daily-checkin")
  await handle.close()
})

test("a service resolves while another one serves the port, then takes over", async () => {
  const port = await freePort()
  const first = await startService({ port, retryMs: 50 })
  assert.ok(first)
  assert.equal(first.shared, undefined)

  const began = Date.now()
  const second = await startService({ port, retryMs: 50 })
  assert.ok(second)
  assert.equal(second.shared, true)
  assert.ok(Date.now() - began < 2000)

  await first.close()
  for (let i = 0; i < 20 && !second.server.listening; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(second.server.listening, true)
  await second.close()
})

test("closing a shared handle before it binds stops its retries", async () => {
  const port = await freePort()
  const first = await startService({ port, retryMs: 50 })
  const second = await startService({ port, retryMs: 50 })
  assert.equal(second.shared, true)
  await second.close()
  await first.close()
})

test("provider import includes gateway providers from plugin-providers.json", async () => {
  const dir = await mkdtemp(join(tmpdir(), "daily-checkin-providers-"))
  const dataDir = join(dir, "data")
  await mkdir(dataDir)
  const configDir = join(dir, "magpie")
  await mkdir(configDir)
  await writeFile(
    join(configDir, "providers.json"),
    JSON.stringify({
      providers: [
        { id: "happycoding", name: "HappyCoding", chat: "https://happycoding.example/chat" },
        { id: "apifuli", name: "", models: ["gpt-6.3-astra"] },
        { id: "hidden-gateway", name: "", hidden: true },
      ],
    }),
  )
  await writeFile(
    join(configDir, "plugin-providers.json"),
    JSON.stringify([
      { id: "apifuli", name: "Apifuli", api: "https://apifuli.example/v1" },
      { id: "hidden-gateway", name: "Hidden", api: "https://hidden.example/v1" },
    ]),
  )
  const token = "test-token"
  const port = await freePort()
  const server = createHttpServer(createHandler({ token, options: { dataDir, configDir }, port }))
  try {
    await waitForServer(server, port)
    const response = await fetch(`http://127.0.0.1:${port}/api/providers?k=${token}`)
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.error, undefined)
    const names = result.providers.map((p) => p.name)
    assert.ok(names.includes("HappyCoding"))
    assert.ok(names.includes("Apifuli"), "gateway provider from plugin-providers.json should be imported")
    const apifuli = result.providers.find((p) => p.name === "Apifuli")
    assert.equal(apifuli.url, "https://apifuli.example")
    assert.ok(!names.includes("Hidden"), "hidden providers should stay excluded")
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
