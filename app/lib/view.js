// DOM rendering. Reads from store, never mutates state.
import { state, visibleGroups, normalizeUrl } from "./store.js"

const listEl = document.getElementById("list")
const emptyEl = document.getElementById("empty")
const summaryEl = document.getElementById("summary")
const groupsEl = document.getElementById("groups")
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

function actionButton(label, action) {
  const button = document.createElement("button")
  button.type = "button"
  button.dataset.act = action
  button.textContent = label
  return button
}

function rowFor(link, pendingDelete) {
  const row = document.createElement("article")
  row.className = link.enabled ? "row" : "row off"
  row.dataset.id = link.id

  const toggle = document.createElement("input")
  toggle.type = "checkbox"
  toggle.checked = link.enabled
  toggle.dataset.act = "toggle"
  toggle.setAttribute("aria-label", `启用 ${link.name}`)

  const main = document.createElement("div")
  main.className = "main"
  const name = document.createElement("div")
  name.className = "name"
  name.textContent = link.name
  const url = document.createElement("div")
  url.className = "url"
  url.textContent = link.url
  url.title = link.url
  main.append(name, url)
  if (link.note) {
    const note = document.createElement("div")
    note.className = "note"
    note.textContent = link.note
    main.append(note)
  }

  const actions = document.createElement("div")
  actions.className = "row-actions"
  actions.append(
    actionButton("打开", "open"),
    actionButton("编辑", "edit"),
    actionButton("↑", "up"),
    actionButton("↓", "down"),
  )
  if (pendingDelete === link.id) {
    const remove = actionButton("确认删除", "delete")
    remove.className = "danger"
    actions.append(remove)
  } else {
    actions.append(actionButton("删除", "delete"))
  }

  row.append(toggle, main, actions)
  return row
}

export function render(pendingDelete = null) {
  listEl.replaceChildren()
  for (const group of visibleGroups()) {
    const section = document.createElement("section")
    section.className = "group"
    const heading = document.createElement("h2")
    const title = document.createElement("span")
    title.textContent = group
    const count = document.createElement("span")
    count.className = "count"
    count.textContent = String(state.links.filter((link) => link.group === group).length)
    heading.append(title, count)
    const rows = document.createElement("div")
    rows.className = "rows"
    for (const link of state.links.filter((link) => link.group === group)) {
      rows.append(rowFor(link, pendingDelete))
    }
    section.append(heading, rows)
    listEl.append(section)
  }

  const enabled = state.links.filter((link) => link.enabled).length
  summaryEl.textContent = `已启用 ${enabled} 个 / 共 ${state.links.length} 个`
  emptyEl.hidden = state.links.length > 0

  groupsEl.replaceChildren(
    ...state.groups.map((group) => {
      const option = document.createElement("option")
      option.value = group
      return option
    }),
  )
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
