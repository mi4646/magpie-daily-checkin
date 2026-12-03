const token = document.querySelector('meta[name="checkin-token"]')?.content || ""
const theme = new URLSearchParams(location.search).get("theme")
document.documentElement.dataset.theme =
  theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches)
    ? "dark"
    : "light"

const listEl = document.getElementById("list")
const emptyEl = document.getElementById("empty")
const summaryEl = document.getElementById("summary")
const openAllButton = document.getElementById("open-all")
const importButton = document.getElementById("import")
const importDialog = document.getElementById("import-dialog")
const importListEl = document.getElementById("import-list")
const importStatusEl = document.getElementById("import-status")
const dialog = document.getElementById("dialog")
const form = document.getElementById("form")
const toastEl = document.getElementById("toast")

let state = { version: 1, groups: [], links: [] }
let busy = false
let saveChain = Promise.resolve()
let pendingDelete = null
let deleteTimer = 0
let toastTimer = 0

const field = (name) => form.elements.namedItem(name)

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

function toast(message, bad = false) {
  toastEl.textContent = message
  toastEl.className = bad ? "toast bad" : "toast"
  toastEl.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, bad ? 7000 : 3000)
}

function newId() {
  try {
    return crypto.randomUUID()
  } catch {
    return `link-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
}

function normalizeUrl(value) {
  try {
    return new URL(value).href
  } catch {
    return value
  }
}

function cleanupGroups() {
  state.groups = state.groups.filter((group) => state.links.some((link) => link.group === group))
  for (const link of state.links) {
    if (!state.groups.includes(link.group)) state.groups.push(link.group)
  }
  if (!state.groups.length) state.groups.push("公益站")
}

function visibleGroups() {
  const groups = []
  for (const group of state.groups) {
    if (state.links.some((link) => link.group === group) && !groups.includes(group)) groups.push(group)
  }
  for (const link of state.links) {
    if (!groups.includes(link.group)) groups.push(link.group)
  }
  return groups
}

function actionButton(label, action) {
  const button = document.createElement("button")
  button.type = "button"
  button.dataset.act = action
  button.textContent = label
  return button
}

function rowFor(link) {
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

function render() {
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
      rows.append(rowFor(link))
    }
    section.append(heading, rows)
    listEl.append(section)
  }

  const enabled = state.links.filter((link) => link.enabled).length
  summaryEl.textContent = `已启用 ${enabled} 个 / 共 ${state.links.length} 个`
  emptyEl.hidden = state.links.length > 0

  const groups = document.getElementById("groups")
  groups.replaceChildren(
    ...state.groups.map((group) => {
      const option = document.createElement("option")
      option.value = group
      return option
    }),
  )
}

function save() {
  cleanupGroups()
  saveChain = saveChain.then(async () => {
    try {
      state = await api("POST", "/api/links", state)
      render()
    } catch (error) {
      toast(`保存失败：${error.message}`, true)
      await load().catch(() => {})
    }
  })
  return saveChain
}

async function load() {
  state = await api("GET", "/api/links")
  render()
}

function renderImport(data) {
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

async function openImport() {
  importListEl.replaceChildren()
  importStatusEl.textContent = "正在读取…"
  importDialog.showModal()
  try {
    renderImport(await api("GET", "/api/providers"))
  } catch (error) {
    importStatusEl.textContent = `读取失败：${error.message}`
  }
}

async function importSelected() {
  const checked = [...importListEl.querySelectorAll('input[type="checkbox"]:checked')]
  if (!checked.length) {
    toast("没有选中供应商", true)
    return
  }
  const existing = new Set(state.links.map((link) => normalizeUrl(link.url)))
  const group = state.groups[0] || "公益站"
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
  render()
  await save()
  toast(`已导入 ${added} 个供应商`)
}

async function openAll() {
  if (busy) return
  await saveChain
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

async function openOne(link) {
  await saveChain
  try {
    const result = await api("POST", "/api/open", { ids: [link.id] })
    if (result.failed.length) toast(`打开失败：${result.failed[0].error}`, true)
    else toast(`已打开 ${link.name}`)
  } catch (error) {
    toast(`打开失败：${error.message}`, true)
  }
}

async function move(link, delta) {
  const sameGroup = state.links.filter((item) => item.group === link.group)
  const next = sameGroup[sameGroup.indexOf(link) + delta]
  if (!next) return
  const a = state.links.indexOf(link)
  const b = state.links.indexOf(next)
  ;[state.links[a], state.links[b]] = [state.links[b], state.links[a]]
  render()
  await save()
}

async function requestDelete(link) {
  if (pendingDelete !== link.id) {
    pendingDelete = link.id
    clearTimeout(deleteTimer)
    deleteTimer = setTimeout(() => {
      if (pendingDelete === link.id) {
        pendingDelete = null
        render()
      }
    }, 3000)
    render()
    return
  }
  clearTimeout(deleteTimer)
  pendingDelete = null
  state.links = state.links.filter((item) => item.id !== link.id)
  cleanupGroups()
  render()
  await save()
}

function openDialog(link) {
  document.getElementById("dialog-title").textContent = link ? "编辑链接" : "添加链接"
  field("id").value = link?.id || ""
  field("name").value = link?.name || ""
  field("url").value = link?.url || ""
  field("group").value = link?.group || state.groups[0] || "公益站"
  field("note").value = link?.note || ""
  dialog.showModal()
  field("name").focus()
}

listEl.addEventListener("click", async (event) => {
  const control = event.target.closest("[data-act]")
  if (!control) return
  const row = control.closest(".row")
  const link = state.links.find((item) => item.id === row?.dataset.id)
  if (!link) return
  if (control.dataset.act === "open") return openOne(link)
  if (control.dataset.act === "edit") return openDialog(link)
  if (control.dataset.act === "delete") return requestDelete(link)
  if (control.dataset.act === "up") return move(link, -1)
  if (control.dataset.act === "down") return move(link, 1)
})

listEl.addEventListener("change", async (event) => {
  const control = event.target.closest('[data-act="toggle"]')
  if (!control) return
  const row = control.closest(".row")
  const link = state.links.find((item) => item.id === row?.dataset.id)
  if (!link) return
  link.enabled = control.checked
  render()
  await save()
})

document.getElementById("add").addEventListener("click", () => openDialog(null))
openAllButton.addEventListener("click", openAll)
importButton.addEventListener("click", openImport)
document.getElementById("import-cancel").addEventListener("click", () => importDialog.close())
document.getElementById("import-add").addEventListener("click", importSelected)
importDialog.addEventListener("click", (event) => {
  if (event.target === importDialog) importDialog.close()
})

document.querySelector('#dialog button[value="cancel"]').addEventListener("click", () => dialog.close())
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close()
})

form.addEventListener("submit", async (event) => {
  event.preventDefault()
  const name = String(field("name").value || "").trim()
  const rawUrl = String(field("url").value || "").trim()
  const group = String(field("group").value || "").trim() || "公益站"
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

  const id = String(field("id").value || "")
  if (id) {
    const link = state.links.find((item) => item.id === id)
    if (link) Object.assign(link, { name, url: url.href, group, note })
  } else {
    state.links.push({ id: newId(), name, url: url.href, group, note, enabled: true })
  }
  if (!state.groups.includes(group)) state.groups.push(group)
  dialog.close()
  render()
  await save()
})

load().catch((error) => {
  summaryEl.textContent = `读取失败：${error.message}`
  toast(`读取失败：${error.message}`, true)
})
