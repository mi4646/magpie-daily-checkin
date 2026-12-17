import test from "node:test"
import assert from "node:assert/strict"
import { createServer as createHttpServer } from "node:http"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHandler } from "../service.mjs"
import { createCheckinManager } from "../lib/checkin.mjs"

const BEIJING_0750 = Date.parse("2026-12-16T23:50:00Z")

function freePort() {
  return new Promise((resolve) => {
    const probe = createHttpServer()
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

function waitForServer(server, port) {
  return new Promise((resolve) => server.listen(port, "127.0.0.1", resolve))
}

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })

async function setup(links = []) {
  const dir = await mkdtemp(join(tmpdir(), "checkin-service-"))
  const dataDir = join(dir, "data")
  await mkdir(dataDir, { recursive: true })
  await writeFile(
    join(dataDir, "links.json"),
    JSON.stringify({ version: 1, groups: ["G"], links }),
  )
  return { dir, dataDir }
}

test("links API keeps checkinMode, defaults it to auto and rejects unknown modes", async (t) => {
  const { dir, dataDir } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const port = await freePort()
  const token = "test-token"
  const manager = createCheckinManager({
    dataDir,
    fetchImpl: async () => jsonResponse({ success: true, data: { checkin_enabled: true } }),
    now: () => BEIJING_0750,
  })
  const server = createHttpServer(createHandler({ token, options: { dataDir }, port, checkin: manager }))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  await waitForServer(server, port)

  const get = await fetch(`http://127.0.0.1:${port}/api/links?k=${token}`)
  const initial = await get.json()
  assert.equal(initial.links.length, 0)

  const save = (links) =>
    fetch(`http://127.0.0.1:${port}/api/links?k=${token}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ version: 1, groups: ["G"], links }),
    })

  const saved = await save([
    {
      id: "a",
      name: "A",
      url: "https://a.test/",
      group: "G",
      enabled: true,
    },
    {
      id: "b",
      name: "B",
      url: "https://b.test/",
      group: "G",
      enabled: true,
      checkinMode: "off",
    },
  ])
  assert.equal(saved.status, 200)
  const state = await saved.json()
  assert.equal(state.links[0].checkinMode, "auto")
  assert.equal(state.links[1].checkinMode, "off")

  const bad = await save([{ id: "c", name: "C", url: "https://c.test/", checkinMode: "unknown" }])
  assert.equal(bad.status, 400)
  assert.match(await bad.text(), /不支持的签到方式/)

  const unauthorized = await fetch(`http://127.0.0.1:${port}/api/checkin`)
  assert.equal(unauthorized.status, 403)
})

test("checkin endpoints expose snapshot, probe, run and private credential flow", async (t) => {
  const { dir, dataDir } = await setup([
    {
      id: "a",
      name: "Site A",
      url: "https://a.test/",
      group: "G",
      enabled: true,
      checkinMode: "auto",
    },
  ])
  t.after(() => rm(dir, { recursive: true, force: true }))
  let posts = 0
  const fetchImpl = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase()
    if (url.endsWith("/api/status")) {
      return jsonResponse({
        success: true,
        data: {
          checkin_enabled: true,
          turnstile_check: false,
          quota_display_type: "USD",
          quota_per_unit: 500000,
        },
      })
    }
    if (url.endsWith("/api/user/checkin") && method === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    if (url.endsWith("/api/user/checkin") && method === "POST") {
      posts += 1
      return jsonResponse({ success: true, data: { quota_awarded: 250000 } })
    }
    throw new Error("unexpected " + url)
  }
  const port = await freePort()
  const token = "test-token"
  const manager = createCheckinManager({
    dataDir,
    fetchImpl,
    now: () => BEIJING_0750,
    random: () => 0,
    sleepImpl: async () => {},
  })
  await manager.writeCredentials("https://a.test", {
    adapter: "new-api",
    mode: "session",
    accessToken: "access-abc",
    accessExpiresAt: BEIJING_0750 + 365 * 24 * 3600_000,
    cookies: [],
    savedAt: BEIJING_0750,
  })
  const server = createHttpServer(createHandler({ token, options: { dataDir }, port, checkin: manager }))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  await waitForServer(server, port)
  const base = `http://127.0.0.1:${port}`

  const initial = await (await fetch(`${base}/api/checkin?k=${token}`)).json()
  assert.equal(initial.settings.enabled, true)
  assert.equal(initial.settings.mode, "random")
  assert.ok(initial.credentials.a)
  assert.equal(JSON.stringify(initial).includes("access-abc"), false)

  const probed = await (
    await fetch(`${base}/api/checkin/probe?k=${token}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ ids: ["a"] }),
    })
  ).json()
  assert.equal(probed.probes.a.status, "supported")

  const run = await (
    await fetch(`${base}/api/checkin/run?k=${token}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ ids: ["a"] }),
    })
  ).json()
  assert.equal(run.results.a.state, "claimed")
  assert.equal(posts, 1)
  assert.equal(JSON.stringify(run).includes("access-abc"), false)

  const settings = await (
    await fetch(`${base}/api/checkin/settings?k=${token}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ enabled: true, mode: "fixed", fixedTime: "08:30" }),
    })
  ).json()
  assert.equal(settings.settings.mode, "fixed")
  assert.equal(settings.settings.fixedTime, "08:30")

  const cleared = await (
    await fetch(`${base}/api/checkin/credential/clear?k=${token}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ id: "a" }),
    })
  ).json()
  assert.equal(cleared.credentials.a, null)
})
