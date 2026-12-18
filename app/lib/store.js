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

export const checkin = {
  loaded: false,
  settings: {
    enabled: true,
    mode: "random",
    fixedTime: "08:00",
    windowStart: "08:00",
    windowEnd: "10:00",
  },
  description: { scheduleShort: "自动签到 08:00–10:00", heroEyebrow: "今天", heroSubline: "", nextRunText: "" },
  turnstileAuto: false,
  probes: {},
  results: {},
  credentials: {},
  adapterOptions: [],
  today: { date: "" },
  auto: null,
  running: false,
  activeId: null,
  probing: false,
  probingIds: new Set(),
  login: null,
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

// Stable partition within each group: enabled links first, disabled after.
// Items are written back into their original slots, so group interleaving in
// the flat array is preserved and enabled-to-enabled order never changes.
export function sortLinks(links) {
  const slots = new Map()
  links.forEach((link, index) => {
    if (!slots.has(link.group)) slots.set(link.group, [])
    slots.get(link.group).push(index)
  })
  const result = links.slice()
  for (const indices of slots.values()) {
    const entries = indices.map((index) => links[index])
    const ordered = [
      ...entries.filter((link) => link.enabled),
      ...entries.filter((link) => !link.enabled),
    ]
    indices.forEach((index, position) => {
      result[index] = ordered[position]
    })
  }
  return result
}

// Same group and same enabled state: the only moves that keep the
// enabled-before-disabled partition intact.
export function canReorder(from, to) {
  return Boolean(from && to && from.group === to.group && from.enabled === to.enabled)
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
