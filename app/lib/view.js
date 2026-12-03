// DOM rendering. Reads from store, never mutates state.
import { state, session, visibleGroups, normalizeUrl } from "./store.js"

const groupsEl = document.getElementById("groups")
const emptyEl = document.getElementById("empty")
const stripEl = document.getElementById("strip")
const stripLabelsEl = document.getElementById("strip-labels")
const stripCountEl = document.getElementById("strip-count")
const bigCountEl = document.getElementById("big-count")
const headlineEl = document.getElementById("headline")
const sublineEl = document.getElementById("subline")
const openAllButton = document.getElementById("open-all")
const dataListEl = document.getElementById("group-list")
const importListEl = document.getElementById("import-list")
const importStatusEl = document.getElementById("import-status")
const toastEl = document.getElementById("toast")

let toastTimer = 0

export function toast(message, bad = false) {
  toastEl.textContent = message
  toastEl.className = bad ? "toast bad" : "toast"
  toastEl.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, bad ? 7000 : 3000)
}

export function toastWithUndo(message, onUndo) {
  toastEl.textContent = ""
  const text = document.createElement("span")
  text.textContent = message
  const button = document.createElement("button")
  button.type = "button"
  button.className = "undo"
  button.textContent = "撤销"
  button.addEventListener("click", () => {
    onUndo()
    toastEl.hidden = true
    clearTimeout(toastTimer)
  })
  toastEl.append(text, button)
  toastEl.className = "toast"
  toastEl.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, 5000)
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function mono(name) {
  const latin = (name.match(/^[A-Za-z0-9]+/) || [""])[0]
  if (/^\d+$/.test(latin)) return latin.slice(0, 2)
  return (latin[0] || name[0] || "?").toUpperCase()
}

function statusFor(link) {
  if (link.id === session.activeId) return ["active", "正在打开"]
  if (session.failed.has(link.id)) return ["failed", "失败"]
  if (session.opened.has(link.id)) return ["opened", "已打开"]
  if (session.running && link.enabled) return ["", "待打开"]
  return null
}

function statusIcon(kind) {
  if (kind === "active") return '<i class="spin"></i>'
  if (kind === "opened") {
    return '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 8 3 3 7-7"/></svg>'
  }
  if (kind === "failed") {
    return '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 5v3.4M8 11.1v.2"/></svg>'
  }
  return '<i class="dot"></i>'
}

function editFormFor(link) {
  const form = document.createElement("div")
  form.className = "edit-form"
  const fields = [
    ["name", "名称", link.name],
    ["url", "网址", link.url],
    ["group", "分组", link.group],
    ["note", "备注", link.note],
  ]
  for (const [key, label, value] of fields) {
    const wrap = document.createElement("label")
    wrap.textContent = label
    const input = document.createElement("input")
    input.dataset.field = key
    input.value = value || ""
    input.autocomplete = "off"
    if (key === "url") {
      input.inputMode = "url"
      input.placeholder = "https://"
    }
    wrap.append(input)
    form.append(wrap)
  }
  const row = document.createElement("div")
  row.className = "wide row"
  const cancel = document.createElement("button")
  cancel.type = "button"
  cancel.className = "cancel"
  cancel.dataset.act = "cancel"
  cancel.textContent = "取消"
  const save = document.createElement("button")
  save.type = "button"
  save.className = "save"
  save.dataset.act = "save"
  save.textContent = "保存"
  row.append(cancel, save)
  form.append(row)
  return form
}

function cardFor(link) {
  const card = document.createElement("article")
  card.className = "card" + (link.enabled ? "" : " off") + (link.id === session.activeId ? " active" : "")
  card.dataset.id = link.id

  const top = document.createElement("div")
  top.className = "card-top"

  const mark = document.createElement("span")
  mark.className = "mono"
  mark.textContent = mono(link.name)

  const identity = document.createElement("div")
  identity.className = "identity"
  const name = document.createElement("div")
  name.className = "name"
  name.textContent = link.name
  const host = document.createElement("div")
  host.className = "host"
  host.textContent = hostOf(link.url)
  identity.append(name, host)
  if (link.note) {
    const note = document.createElement("div")
    note.className = "note"
    note.textContent = link.note
    identity.append(note)
  }

  const toggle = document.createElement("label")
  toggle.className = "switch"
  const input = document.createElement("input")
  input.type = "checkbox"
  input.checked = link.enabled
  input.disabled = session.running
  input.dataset.act = "toggle"
  input.setAttribute("aria-label", `启用 ${link.name}`)
  const track = document.createElement("i")
  toggle.style.cursor = session.running ? "default" : "pointer"
  toggle.append(input, track)

  top.append(mark, identity, toggle)

  const foot = document.createElement("div")
  foot.className = "foot"
  const left = document.createElement("div")
  left.className = "foot-left"
  const status = statusFor(link)
  if (status) {
    const badge = document.createElement("span")
    badge.className = "status" + (status[0] ? ` ${status[0]}` : "")
    badge.innerHTML = statusIcon(status[0])
    badge.append(document.createTextNode(status[1]))
    left.append(badge)
  }
  if (!session.running) {
    const open = document.createElement("button")
    open.type = "button"
    open.className = "open-btn"
    open.dataset.act = "open"
    open.textContent = session.opened.has(link.id) ? "再打开" : "打开"
    open.innerHTML =
      '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h7v7M13 3 6 10"/></svg>' +
      open.textContent
    left.append(open)
  }

  const actions = document.createElement("div")
  actions.className = "actions"
  const edit = document.createElement("button")
  edit.type = "button"
  edit.className = "icon"
  edit.dataset.act = "edit"
  edit.setAttribute("aria-label", "编辑")
  edit.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m3 13 1-4 7-7 3 3-7 7-4 1Z"/></svg>'
  const remove = document.createElement("button")
  remove.type = "button"
  remove.className = "icon"
  remove.dataset.act = "delete"
  remove.setAttribute("aria-label", "删除")
  remove.innerHTML =
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h10M6 5V3h4v2M4.5 5l.6 8h5.8l.6-8"/></svg>'
  const grip = document.createElement("button")
  grip.type = "button"
  grip.className = "grip"
  grip.draggable = true
  grip.dataset.act = "drag"
  grip.setAttribute("aria-label", "拖拽排序，或用上下方向键移动")
  grip.title = "拖拽排序（方向键也可移动）"
  grip.innerHTML =
    '<svg width="9" height="14" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1.1"/><circle cx="7" cy="3" r="1.1"/><circle cx="3" cy="8" r="1.1"/><circle cx="7" cy="8" r="1.1"/><circle cx="3" cy="13" r="1.1"/><circle cx="7" cy="13" r="1.1"/></svg>'
  actions.append(edit, remove, grip)

  if (session.running) foot.append(left)
  else foot.append(left, actions)
  card.append(top, foot)
  if (session.editingId === link.id) card.append(editFormFor(link))
  return card
}

function groupSection(group) {
  const links = state.links.filter((link) => link.group === group)
  const section = document.createElement("section")
  section.className = "group"
  const heading = document.createElement("div")
  heading.className = "gh"
  const title = document.createElement("b")
  title.textContent = group
  const count = document.createElement("span")
  count.className = "count-pill"
  count.textContent = String(links.length)
  const label = document.createElement("span")
  label.textContent = "个条目"
  const rule = document.createElement("span")
  rule.className = "rule"
  heading.append(title, count, label, rule)
  const grid = document.createElement("div")
  grid.className = "grid"
  for (const link of links) grid.append(cardFor(link))
  section.append(heading, grid)
  return section
}

function renderStrip(enabled) {
  stripEl.style.setProperty("--n", String(Math.max(enabled.length, 1)))
  stripLabelsEl.style.setProperty("--n", String(Math.max(enabled.length, 1)))
  const done = enabled.filter((link) => session.opened.has(link.id)).length
  stripCountEl.textContent = `${done} / ${enabled.length}`
  if (!enabled.length) {
    stripEl.innerHTML = '<div class="strip-empty">还没有启用的站点</div>'
    stripLabelsEl.replaceChildren()
    return
  }
  stripEl.replaceChildren(
    ...enabled.map((link) => {
      const kind = link.id === session.activeId ? "active" : session.failed.has(link.id) ? "failed" : session.opened.has(link.id) ? "opened" : ""
      const seg = document.createElement("button")
      seg.type = "button"
      seg.className = "seg" + (kind ? ` ${kind}` : "")
      seg.dataset.id = link.id
      seg.innerHTML = '<span class="fill"></span>'
      const word = kind === "active" ? "正在打开" : kind === "failed" ? "失败" : kind === "opened" ? "已打开" : "待打开"
      seg.title = `${link.name} · ${word}`
      seg.setAttribute("aria-label", `${link.name}：${word}，点击单独打开`)
      return seg
    }),
  )
  stripLabelsEl.replaceChildren(
    ...enabled.map((link) => {
      const kind = link.id === session.activeId ? "active" : session.failed.has(link.id) ? "failed" : session.opened.has(link.id) ? "opened" : ""
      const label = document.createElement("span")
      label.className = "strip-label" + (kind ? ` ${kind}` : "")
      label.textContent = mono(link.name)
      return label
    }),
  )
}

export function render() {
  const groups = visibleGroups()
  groupsEl.replaceChildren(...groups.map(groupSection))
  emptyEl.hidden = state.links.length > 0

  const enabled = state.links.filter((link) => link.enabled)
  const done = enabled.filter((link) => session.opened.has(link.id)).length
  const failedCount = enabled.filter((link) => session.failed.has(link.id)).length
  const nextCount = String(enabled.length).padStart(2, "0")
  if (bigCountEl.textContent !== nextCount) {
    bigCountEl.textContent = nextCount
    bigCountEl.classList.remove("bump")
    void bigCountEl.offsetWidth
    bigCountEl.classList.add("bump")
  }
  headlineEl.textContent = enabled.length ? "一次打开今天的清单" : "先添加一个站点"

  if (session.running && session.activeId) {
    const active = state.links.find((link) => link.id === session.activeId)
    sublineEl.textContent = `正在打开 ${Math.min(done + 1, enabled.length)} / ${enabled.length} · ${active ? active.name : ""}`
  } else if (session.running) {
    sublineEl.textContent = `已打开 ${done} / ${enabled.length}`
  } else if (done || failedCount) {
    const failed = failedCount ? `，失败 ${failedCount} 个` : ""
    sublineEl.textContent = `本次已打开 ${done} 个${failed} · 只代表网页已打开，不判断签到结果`
  } else {
    sublineEl.textContent = "按清单顺序交给默认浏览器，间隔 400ms。只打开网页，不判断签到结果。"
  }

  openAllButton.disabled = session.running || !enabled.length
  openAllButton.innerHTML = session.running
    ? '<i class="spin"></i>打开中'
    : `全部打开<span class="n">${enabled.length}</span>`

  dataListEl.replaceChildren(
    ...state.groups.map((group) => {
      const option = document.createElement("option")
      option.value = group
      return option
    }),
  )

  renderStrip(enabled)
}

export function renderImport(data) {
  importListEl.replaceChildren()
  if (data?.error) {
    importStatusEl.textContent = data.error
    return
  }
  const providers = Array.isArray(data?.providers) ? data.providers : []
  if (!providers.length) {
    importStatusEl.textContent = "没有找到可导入的供应商"
    return
  }
  importStatusEl.textContent = `找到 ${providers.length} 个供应商`
  const existing = new Set(state.links.map((link) => normalizeUrl(link.url)))
  for (const provider of providers) {
    const siteUrl = normalizeUrl(provider.url)
    const added = existing.has(siteUrl)
    const row = document.createElement("div")
    row.className = added ? "import-row added" : "import-row"
    const label = document.createElement("label")
    const input = document.createElement("input")
    input.type = "checkbox"
    input.value = siteUrl
    input.dataset.name = provider.name
    input.disabled = added
    const text = document.createElement("div")
    const name = document.createElement("div")
    name.className = "import-name"
    name.textContent = provider.name
    if (provider.off) {
      const tag = document.createElement("span")
      tag.className = "import-tag"
      tag.textContent = "已关闭"
      name.append(tag)
    }
    if (added) {
      const tag = document.createElement("span")
      tag.className = "import-tag"
      tag.textContent = "已在清单"
      name.append(tag)
    }
    const url = document.createElement("div")
    url.className = "import-url"
    url.textContent = provider.url
    text.append(name, url)
    label.append(input, text)
    row.append(label)
    importListEl.append(row)
  }
}
