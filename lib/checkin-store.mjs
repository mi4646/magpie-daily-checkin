import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { dirname, join } from "node:path"
import { createEmptyCheckinState, normalizeCheckinState } from "./schedule.mjs"

export function checkinPaths(dataDir) {
  return {
    settings: join(dataDir, "settings.json"),
    state: join(dataDir, "checkin-state.json"),
    credentials: join(dataDir, "credentials.json"),
  }
}

async function readJson(file) {
  let text
  try {
    text = await readFile(file, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return null
    throw error
  }
  try {
    return JSON.parse(text)
  } catch {
    try {
      await rename(file, `${file}.broken-${new Date().toISOString().replace(/[:.]/g, "-")}`)
    } catch {
      /* keep the original error if the file vanished */
    }
    return null
  }
}

const writeChains = new Map()

export function writeJsonFile(file, value) {
  const previous = writeChains.get(file) || Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      const temporary = `${file}.tmp-${process.pid}-${randomUUID()}`
      await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 })
      await rename(temporary, file)
    })
  writeChains.set(file, next)
  return next
}

export async function loadCheckinSettings(dataDir) {
  const file = checkinPaths(dataDir).settings
  const data = await readJson(file)
  return {
    schedule: data?.schedule && typeof data.schedule === "object" ? data.schedule : null,
    turnstileAuto: data?.turnstileAuto === true,
  }
}

export async function saveCheckinSettings(dataDir, settings) {
  await writeJsonFile(checkinPaths(dataDir).settings, {
    version: 1,
    schedule: settings.schedule,
    turnstileAuto: settings.turnstileAuto === true,
  })
}

export async function loadCheckinState(dataDir) {
  const file = checkinPaths(dataDir).state
  const data = await readJson(file)
  return data ? normalizeCheckinState(data) : createEmptyCheckinState()
}

export async function saveCheckinState(dataDir, state) {
  await writeJsonFile(checkinPaths(dataDir).state, state)
}

export async function loadCredentials(dataDir) {
  const file = checkinPaths(dataDir).credentials
  const data = await readJson(file)
  if (!data || typeof data !== "object" || !data.credentials || typeof data.credentials !== "object") {
    return { version: 1, credentials: {} }
  }
  return { version: 1, credentials: data.credentials }
}

export async function saveCredentials(dataDir, data) {
  await writeJsonFile(checkinPaths(dataDir).credentials, { version: 1, credentials: data.credentials || {} })
}
