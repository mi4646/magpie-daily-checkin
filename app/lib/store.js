// State and persistence for the check-in page. No DOM access here.
export const DEFAULT_GROUP = "公益站"

export const state = {
  version: 1,
  groups: [],
  links: [],
}

// Per-session opening/edit state. Never persisted: "本次打开" is feedback for
// this run only, not a daily check-in record.
export const session = {
  running: false,
  activeId: null,
  opened: new Set(),
  failed: new Map(),
  editingId: null,
}

let saveChain = Promise.resolve()

export function newId() {
  try {
    return crypto.randomUUID()
  } catch {
    return `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

export function normalizeUrl(value) {
  try {
    return new URL(value).href
  } catch {
    return value
  }
}

export function cleanupGroups() {
  state.groups = state.groups.filter((group) => state.links.some((link) => link.group === group))
  for (const link of state.links) {
    if (!state.groups.includes(link.group)) state.groups.push(link.group)
  }
  if (!state.groups.length) state.groups.push(DEFAULT_GROUP)
}

export function visibleGroups() {
  const groups = []
  for (const group of state.groups) {
    if (state.links.some((link) => link.group === group) && !groups.includes(group)) groups.push(group)
  }
  for (const link of state.links) {
    if (!groups.includes(link.group)) groups.push(link.group)
  }
  return groups
}

export function snapshot() {
  return JSON.parse(JSON.stringify(state))
}

export function restore(snap) {
  state.version = snap.version
  state.groups = snap.groups
  state.links = snap.links
}

// Serializes writes so rapid edits don't interleave. On failure the caller
// is expected to restore a snapshot and re-render.
export function enqueueSave(task) {
  saveChain = saveChain.then(task, task)
  return saveChain
}
