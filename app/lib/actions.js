// HTTP actions, open flow and form handlers. Each public function mutates
// store state then triggers a render through the callback supplied at init.
import {
  state,
  session,
  newId,
  normalizeUrl,
  cleanupGroups,
  sortLinks,
  canReorder,
  snapshot,
  restore,
  enqueueSave,
  DEFAULT_GROUP,
} from "./store.js"
import { toast, toastWithUndo, renderImport } from "./view.js"

const token = document.querySelector('meta[name="checkin-token"]')?.content || ""
const OPEN_GAP_MS = 400
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function api(method, path, body) {
  const response = await fetch(`${path}?k=${encodeURIComponent(token)}`, {
    method,
    cache: "no-store",
    headers: body === undefined ? undefined : { "Content-Type": "text/plain;charset=UTF-8" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    const message = await response.text()
    throw new Error(message || `HTTP ${response.status}`)
  }
  return response.json()
}

let renderNow = () => {}
export function onRender(fn) {
  renderNow = fn
}

export async function load() {
  const data = await api("GET", "/api/links")
  state.version = data.version
  state.groups = data.groups
  state.links = sortLinks(data.links)
  renderNow()
}

// Saves the current state. On failure restores the snapshot taken before
// the caller mutated state, then re-renders.
function save(before) {
  cleanupGroups()
  state.links = sortLinks(state.links)
  return enqueueSave(async () => {
    try {
      const data = await api("POST", "/api/links", state)
      state.version = data.version
      state.groups = data.groups
      state.links = data.links
      renderNow()
    } catch (error) {
      restore(before)
      renderNow()
      toast(`保存失败：${error.message}`, true)
    }
  })
}

export async function loadProviders() {
  return api("GET", "/api/providers")
}

export async function openAll() {
  if (session.running) return
  const targets = state.links.filter((link) => link.enabled)
  if (!targets.length) {
    toast("没有已启用的链接", true)
    return
  }
  session.running = true
  session.opened = new Set()
  session.failed = new Map()
  session.activeId = null
  session.editingId = null
  renderNow()

  for (let index = 0; index < targets.length; index += 1) {
    const link = targets[index]
    session.activeId = link.id
    renderNow()
    try {
      const result = await api("POST", "/api/open", { ids: [link.id] })
      if (result.failed?.length) session.failed.set(link.id, result.failed[0].error || "打开失败")
      else session.opened.add(link.id)
    } catch (error) {
      session.failed.set(link.id, error.message)
    }
    session.activeId = null
    renderNow()
    if (index < targets.length - 1) await sleep(OPEN_GAP_MS)
  }

  session.running = false
  renderNow()
  const opened = session.opened.size
  const failed = session.failed.size
  if (failed) {
    const names = [...session.failed.keys()]
      .map((id) => state.links.find((link) => link.id === id)?.name)
      .filter(Boolean)
    toast(`已打开 ${opened} 个，失败 ${failed} 个${names.length ? `：${names.join("、")}` : ""}`, true)
  } else {
    toast(`已打开 ${opened} 个网页`)
  }
}

export async function openOne(link) {
  if (session.running) return
  session.running = true
  session.activeId = link.id
  renderNow()
  try {
    const result = await api("POST", "/api/open", { ids: [link.id] })
    if (result.failed?.length) session.failed.set(link.id, result.failed[0].error || "打开失败")
    else session.opened.add(link.id)
  } catch (error) {
    session.failed.set(link.id, error.message)
  }
  session.activeId = null
  session.running = false
  renderNow()
  if (session.failed.has(link.id)) toast(`打开失败：${session.failed.get(link.id)}`, true)
  else toast(`已打开 ${link.name}`)
}

export async function toggleEnabled(link, checked) {
  if (session.running) return
  const before = snapshot()
  link.enabled = checked
  if (!checked) {
    session.opened.delete(link.id)
    session.failed.delete(link.id)
  }
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
}

export async function move(link, delta) {
  if (session.running) return
  const sameGroup = state.links.filter((item) => item.group === link.group)
  const next = sameGroup[sameGroup.indexOf(link) + delta]
  if (!canReorder(link, next)) return
  const before = snapshot()
  const a = state.links.indexOf(link)
  const b = state.links.indexOf(next)
  ;[state.links[a], state.links[b]] = [state.links[b], state.links[a]]
  renderNow()
  await save(before)
}

export async function reorder(draggedId, targetId) {
  if (session.running || draggedId === targetId) return
  const dragged = state.links.find((link) => link.id === draggedId)
  const target = state.links.find((link) => link.id === targetId)
  if (!dragged || !canReorder(dragged, target)) return
  const before = snapshot()
  state.links = state.links.filter((link) => link.id !== draggedId)
  const targetIndex = state.links.findIndex((link) => link.id === targetId)
  state.links.splice(targetIndex, 0, dragged)
  renderNow()
  await save(before)
}

export function startEdit(link) {
  if (session.running) return
  session.editingId = link.id
  renderNow()
  requestAnimationFrame(() => {
    const input = document.querySelector(`.card[data-id="${link.id}"] [data-field="name"]`)
    if (input) input.focus()
  })
}

export function cancelEdit() {
  session.editingId = null
  renderNow()
}

export async function saveEdit(card) {
  const link = state.links.find((item) => item.id === card.dataset.id)
  if (!link) return
  const field = (name) => card.querySelector(`[data-field="${name}"]`)?.value ?? ""
  const name = field("name").trim()
  const rawUrl = field("url").trim()
  const group = field("group").trim() || DEFAULT_GROUP
  const note = field("note").trim()
  if (!name) {
    toast("名称不能为空", true)
    return
  }
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    toast("网址格式不正确", true)
    return
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) {
    toast("只支持不带账号密码的 https:// 链接", true)
    return
  }
  const before = snapshot()
  Object.assign(link, { name, url: url.href, group, note })
  if (!state.groups.includes(group)) state.groups.push(group)
  session.editingId = null
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
}

export async function deleteLink(link) {
  if (session.running) return
  const before = snapshot()
  const index = state.links.indexOf(link)
  if (index < 0) return
  state.links = state.links.filter((item) => item.id !== link.id)
  cleanupGroups()
  session.opened.delete(link.id)
  session.failed.delete(link.id)
  if (session.editingId === link.id) session.editingId = null
  renderNow()
  toastWithUndo(`已删除 ${link.name}`, async () => {
    if (state.links.some((item) => item.id === link.id)) return
    const undoBefore = snapshot()
    state.links.splice(index, 0, link)
    cleanupGroups()
    state.links = sortLinks(state.links)
    renderNow()
    await save(undoBefore)
  })
  await save(before)
}

const addDialog = document.getElementById("add-dialog")
const addForm = document.getElementById("add-form")
const field = (name) => addForm.elements.namedItem(name)

export function openAddDialog() {
  addForm.reset()
  field("group").value = state.groups[0] || DEFAULT_GROUP
  addDialog.showModal()
  field("name").focus()
}

export async function submitAdd(event) {
  event.preventDefault()
  const name = String(field("name").value || "").trim()
  const rawUrl = String(field("url").value || "").trim()
  const group = String(field("group").value || "").trim() || DEFAULT_GROUP
  const note = String(field("note").value || "").trim()
  let url
  try {
    url = new URL(rawUrl)
  } catch {
    toast("网址格式不正确", true)
    return
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) {
    toast("只支持不带账号密码的 https:// 链接", true)
    return
  }
  if (!name) {
    toast("名称不能为空", true)
    return
  }
  const before = snapshot()
  state.links.push({ id: newId(), name, url: url.href, group, note, enabled: true })
  if (!state.groups.includes(group)) state.groups.push(group)
  addDialog.close()
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
}

const importDialog = document.getElementById("import-dialog")
const importListEl = document.getElementById("import-list")
const importStatusEl = document.getElementById("import-status")

export async function openImport() {
  importListEl.replaceChildren()
  importStatusEl.textContent = "正在读取…"
  importDialog.showModal()
  try {
    renderImport(await loadProviders())
  } catch (error) {
    importStatusEl.textContent = `读取失败：${error.message}`
  }
}

export async function importSelected() {
  const checked = [...importListEl.querySelectorAll('input[type="checkbox"]:checked')]
  if (!checked.length) {
    toast("没有选中供应商", true)
    return
  }
  const before = snapshot()
  const existing = new Set(state.links.map((link) => normalizeUrl(link.url)))
  const group = state.groups[0] || DEFAULT_GROUP
  let added = 0
  for (const input of checked) {
    const url = normalizeUrl(input.value)
    if (existing.has(url)) continue
    state.links.push({
      id: newId(),
      name: input.dataset.name || url,
      url,
      group,
      note: "",
      enabled: true,
    })
    existing.add(url)
    added += 1
  }
  if (!added) {
    toast("选中的供应商已在清单里", true)
    return
  }
  importDialog.close()
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
  toast(`已导入 ${added} 个供应商`)
}
