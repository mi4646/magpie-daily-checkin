// HTTP actions and form handlers. Each public function mutates store state
// then triggers a render through the callback supplied at init time.
import {
  state,
  newId,
  normalizeUrl,
  cleanupGroups,
  snapshot,
  restore,
  enqueueSave,
  DEFAULT_GROUP,
} from "./store.js"
import { toast, toastWithUndo, renderImport } from "./view.js"

const token = document.querySelector('meta[name="checkin-token"]')?.content || ""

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
  state.links = data.links
  renderNow()
}

// Saves the current state. On failure restores the snapshot taken before
// the caller mutated state, then re-renders.
function save(before) {
  cleanupGroups()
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

let busy = false
const openAllButton = document.getElementById("open-all")

export async function openAll() {
  if (busy) return
  const ids = state.links.filter((link) => link.enabled).map((link) => link.id)
  if (!ids.length) {
    toast("没有已启用的链接", true)
    return
  }
  busy = true
  openAllButton.disabled = true
  openAllButton.textContent = "打开中…"
  try {
    const result = await api("POST", "/api/open", { ids })
    if (result.failed.length) {
      toast(
        `已打开 ${result.opened.length} 个，失败 ${result.failed.length} 个：${result.failed
          .map((item) => item.name)
          .join("、")}`,
        true,
      )
    } else {
      toast(`已打开 ${result.opened.length} 个网页`)
    }
  } catch (error) {
    toast(`打开失败：${error.message}`, true)
  } finally {
    busy = false
    openAllButton.disabled = false
    openAllButton.textContent = "全部打开"
  }
}

export async function openOne(link) {
  try {
    const result = await api("POST", "/api/open", { ids: [link.id] })
    if (result.failed.length) toast(`打开失败：${result.failed[0].error}`, true)
    else toast(`已打开 ${link.name}`)
  } catch (error) {
    toast(`打开失败：${error.message}`, true)
  }
}

export async function move(link, delta) {
  const before = snapshot()
  const sameGroup = state.links.filter((item) => item.group === link.group)
  const next = sameGroup[sameGroup.indexOf(link) + delta]
  if (!next) return
  const a = state.links.indexOf(link)
  const b = state.links.indexOf(next)
  ;[state.links[a], state.links[b]] = [state.links[b], state.links[a]]
  renderNow()
  await save(before)
}

let pendingDelete = null
let deleteTimer = 0

export function getPendingDelete() {
  return pendingDelete
}

export async function requestDelete(link) {
  if (pendingDelete !== link.id) {
    pendingDelete = link.id
    clearTimeout(deleteTimer)
    deleteTimer = setTimeout(() => {
      if (pendingDelete === link.id) {
        pendingDelete = null
        renderNow(pendingDelete)
      }
    }, 3000)
    renderNow(pendingDelete)
    return
  }
  clearTimeout(deleteTimer)
  pendingDelete = null
  const before = snapshot()
  const removed = link
  state.links = state.links.filter((item) => item.id !== link.id)
  cleanupGroups()
  renderNow()
  let undone = false
  toastWithUndo(`已删除 ${removed.name}`, async () => {
    undone = true
    state.links.push(removed)
    cleanupGroups()
    renderNow()
    await save(snapshot())
  })
  // If not undone within the toast window, persist the deletion.
  setTimeout(async () => {
    if (!undone) await save(before)
  }, 5000)
}

const dialog = document.getElementById("dialog")
const form = document.getElementById("form")
const field = (name) => form.elements.namedItem(name)

export function openDialog(link) {
  document.getElementById("dialog-title").textContent = link ? "编辑链接" : "添加链接"
  field("id").value = link?.id || ""
  field("name").value = link?.name || ""
  field("url").value = link?.url || ""
  field("group").value = link?.group || state.groups[0] || DEFAULT_GROUP
  field("note").value = link?.note || ""
  dialog.showModal()
  field("name").focus()
}

export async function submitForm(event) {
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
  const id = String(field("id").value || "")
  if (id) {
    const link = state.links.find((item) => item.id === id)
    if (link) Object.assign(link, { name, url: url.href, group, note })
  } else {
    state.links.push({ id: newId(), name, url: url.href, group, note, enabled: true })
  }
  if (!state.groups.includes(group)) state.groups.push(group)
  dialog.close()
  renderNow()
  await save(before)
}

export async function toggleEnabled(link, checked) {
  const before = snapshot()
  link.enabled = checked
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
  renderNow()
  await save(before)
  toast(`已导入 ${added} 个供应商`)
}
