// DOM rendering. Reads from store, never mutates state.
import { state, session, checkin, visibleGroups, normalizeUrl } from "./store.js"

const groupsEl = document.getElementById("groups")
const emptyEl = document.getElementById("empty")
const stripEl = document.getElementById("strip")
const stripLabelsEl = document.getElementById("strip-labels")
const stripCountEl = document.getElementById("strip-count")
const stripTitleEl = document.getElementById("strip-title")
const bigCountEl = document.getElementById("big-count")
const bigCountLabelEl = document.getElementById("big-count-label")
const eyebrowEl = document.getElementById("eyebrow")
const headlineEl = document.getElementById("headline")
const sublineEl = document.getElementById("subline")
const autoScheduleLabelEl = document.getElementById("auto-schedule-label")
const signAllButton = document.getElementById("sign-all")
const openAllButton = document.getElementById("open-all")
const dataListEl = document.getElementById("group-list")
const importListEl = document.getElementById("import-list")
const importStatusEl = document.getElementById("import-status")
const toastEl = document.getElementById("toast")

let toastTimer = 0

const ICON_PATHS = {
  check: '<path d="m3 8 3 3 7-7"/>',
  "check-check": '<path d="m2 8 3 3 5-6M7.5 8.5 9 10l4.5-5"/>',
  alert: '<circle cx="8" cy="8" r="6"/><path d="M8 5v3.4M8 11.1v.2"/>',
  warn: '<path d="M8 2.5 14 13H2L8 2.5Z"/><path d="M8 6.5v3M8 11.2v.2"/>',
  "log-in": '<path d="M6 3h7v10H6M9 8H2m0 0 2.5-2.5M2 8l2.5 2.5"/>',
  "wifi-off": '<path d="M2.5 5.5c3-2.7 8-2.7 11 0M5 8.4c1.7-1.5 4.3-1.5 6 0M8 11.5v.2M3 3l10 10"/>',
  minus: '<path d="M3 8h10"/>',
  circle: '<circle cx="8" cy="8" r="3"/>',
  "rotate-cw": '<path d="M13 8a5 5 0 1 1-1.5-3.5M13 3v3h-3"/>',
  "external-link": '<path d="M6 3h7v7M13 3 6 10"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  lock: '<rect x="3" y="7" width="10" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/>',
}

function svg(name, size = 12) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ICON_PATHS.circle}</svg>`
}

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

function isBusyView() {
  return session.running || checkin.running || Boolean(checkin.login)
}

function hasCredential(link) {
  return Boolean(checkin.credentials[link.id])
}

function isLoggedIn(link) {
  return hasCredential(link) && checkin.results[link.id]?.state !== "need_login"
}

function formatSavedAt(timestamp) {
  if (!timestamp) return ""
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n) => String(n).padStart(2, "0")
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatClock(timestamp) {
  if (!timestamp) return ""
  const d = new Date(timestamp)
  if (Number.isNaN(d.getTime())) return ""
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
}

function checkinViewFor(link) {
  const probe = checkin.probes[link.id]
  const result = checkin.results[link.id]
  if (checkin.activeId === link.id && checkin.running) {
    return { tone: "neutral", label: "签到中", icon: "spin", message: "", actions: "none" }
  }
  if (!link.enabled) {
    return {
      tone: "off",
      label: "已停用",
      icon: "minus",
      message: probe?.adapterName ? `已适配 ${probe.adapterName} · 不参与自动签到` : "不参与自动签到",
      actions: "none",
    }
  }
  if (checkin.probingIds.has(link.id) || (!probe && checkin.loaded)) {
    return { tone: "neutral", label: "探测中", icon: "spin", message: "", actions: "none" }
  }
  if (!probe) return null
  if (probe.status === "off") {
    return { tone: "off", label: "接口签到已关闭", icon: "minus", message: probe.message || "在编辑里可重新开启", actions: "none" }
  }
  if (probe.status === "excluded") {
    return { tone: "off", label: "由 EMRank 插件签到", icon: "minus", message: probe.message || "本插件不重复适配", actions: "none" }
  }
  if (probe.status === "unsupported") {
    return { tone: "off", label: probe.label || "不支持接口签到", icon: "minus", message: probe.message || "未找到签到接口", actions: "reprobe" }
  }
  if (probe.status === "unreachable") {
    return { tone: "danger", label: probe.label || "不可达", icon: "wifi-off", message: probe.message || "无法访问站点", actions: "reprobe" }
  }
  if (probe.status === "disabled-feature") {
    return { tone: "warn", label: probe.label || "未开放签到", icon: "warn", message: probe.message || "站点未启用签到功能", actions: "reprobe" }
  }
  if (probe.status !== "supported") {
    return { tone: "off", label: probe.label || "不支持接口签到", icon: "minus", message: probe.message || "", actions: "reprobe" }
  }
  if (result) {
    const map = {
      claimed: { tone: "done", label: "已签到", icon: "check", actions: "signed" },
      done: { tone: "done", label: "今日已签过", icon: "check", actions: "signed" },
      need_login: { tone: "warn", label: result.expired ? "需重新登录" : "需登录", icon: "log-in", actions: "sign" },
      manual: { tone: "warn", label: "需网页签到", icon: "warn", actions: "sign" },
      failed: { tone: "danger", label: "失败", icon: "alert", actions: "retry" },
    }
    const info = map[result.state] || { tone: "warn", label: "未签到", icon: "circle", actions: "sign" }
    const reward = result.reward ? (String(result.reward).startsWith("+") ? result.reward : `+${result.reward}`) : ""
    return { ...info, message: ["claimed", "done"].includes(result.state) ? "" : result.message || "", reward, time: formatClock(result.attemptedAt) }
  }
  if (!hasCredential(link)) {
    return { tone: "warn", label: "需登录", icon: "log-in", message: "首次签到需登录一次站点", actions: "sign" }
  }
  return { tone: "neutral", label: "未签到", icon: "circle", message: "尚未签到，点「签到」立即执行", actions: "sign" }
}

function statusFor(link) {
  if (link.id === session.activeId) return ["active", "正在打开"]
  if (session.failed.has(link.id)) return ["failed", "失败"]
  if (session.opened.has(link.id)) return session.running ? ["opened", "已打开"] : null
  if (session.running && link.enabled) return ["", "待打开"]
  return null
}

function statusIcon(kind) {
  if (kind === "active") return '<i class="spin"></i>'
  if (kind === "opened") return svg("check", 10)
  if (kind === "failed") return svg("alert", 10)
  return '<i class="dot"></i>'
}

function makeEditField(key, label, value, { wide = false, options = null } = {}) {
  const wrap = document.createElement("label")
  wrap.className = wide ? "wide" : ""
  wrap.textContent = label
  let input
  if (options) {
    input = document.createElement("select")
    for (const option of options) {
      const node = document.createElement("option")
      node.value = option.value
      node.textContent = option.label
      input.append(node)
    }
    input.value = value
  } else {
    input = document.createElement("input")
    input.value = value || ""
    input.autocomplete = "off"
    if (key === "url") {
      input.inputMode = "url"
      input.placeholder = "https://"
    }
  }
  input.dataset.field = key
  wrap.append(input)
  return wrap
}

function editFormFor(link) {
  const form = document.createElement("div")
  form.className = "edit-form"
  form.append(
    makeEditField("name", "名称", link.name),
    makeEditField("group", "分组", link.group),
    makeEditField("url", "网址", link.url, { wide: true }),
    makeEditField("checkinMode", "签到方式", link.checkinMode || "auto", {
      wide: true,
      options: [
        { value: "auto", label: "自动探测" },
        { value: "off", label: "关闭接口签到" },
        ...checkin.adapterOptions.map((adapter) => ({ value: adapter.id, label: adapter.name })),
      ],
    }),
    makeEditField("note", "备注", link.note, { wide: true }),
  )
  if (hasCredential(link)) {
    const row = document.createElement("div")
    row.className = "wide credential-row"
    const left = document.createElement("span")
    left.className = "credential-status"
    left.innerHTML = `${svg("check", 11)}已保存登录凭据`
    const clear = document.createElement("button")
    clear.type = "button"
    clear.className = "credential-clear"
    clear.dataset.act = "clear-credential"
    clear.textContent = "清除登录"
    row.append(left, clear)
    form.append(row)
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

function checkinActionsFor(link, info) {
  if (!info || !info.actions || info.actions === "none") return null
  const wrap = document.createElement("div")
  wrap.className = "checkin-actions"
  const busy = isBusyView() || checkin.probingIds.has(link.id)
  if (info.actions === "reprobe") {
    const button = document.createElement("button")
    button.type = "button"
    button.className = "btn-reprobe"
    button.dataset.act = "reprobe"
    button.disabled = busy
    button.innerHTML = `${svg("rotate-cw", 10)}重新探测`
    wrap.append(button)
    return wrap
  }
  if (!link.enabled) return null
  let auth
  if (isLoggedIn(link)) {
    const badge = document.createElement("span")
    badge.className = "btn-logged-in"
    const when = formatSavedAt(checkin.credentials[link.id]?.savedAt)
    badge.title = when ? `已保存登录凭据 · 保存于 ${when}` : "已保存登录凭据"
    badge.innerHTML = `${svg("lock", 11)}已登录`
    auth = badge
  } else {
    const login = document.createElement("button")
    login.type = "button"
    login.className = "btn-login"
    login.dataset.act = "login"
    login.disabled = busy
    login.innerHTML = `${svg("log-in", 11)}登录`
    auth = login
  }
  if (info.actions === "signed") {
    const signed = document.createElement("span")
    signed.className = "btn-signed"
    signed.innerHTML = `${svg("check", 11)}已签`
    wrap.append(auth, signed)
    return wrap
  }
  const sign = document.createElement("button")
  sign.type = "button"
  sign.className = "btn-sign"
  sign.dataset.act = "sign"
  sign.disabled = busy
  if (info.actions === "retry") {
    sign.innerHTML = `${svg("rotate-cw", 11)}重试`
  } else {
    sign.innerHTML = `${svg("check", 11)}签到`
  }
  wrap.append(auth, sign)
  return wrap
}

function checkinRowFor(link, info) {
  if (!info) return null
  const wrap = document.createElement("div")
  wrap.className = "checkin-wrap"
  const row = document.createElement("div")
  row.className = "checkin-row"
  const badge = document.createElement("span")
  badge.className = `badge ${info.tone}`
  if (info.icon === "spin") badge.innerHTML = '<i class="spin"></i>'
  else badge.innerHTML = svg(info.icon || "circle", 11)
  const label = document.createElement("span")
  label.textContent = info.label
  badge.append(label)
  row.append(badge)
  if (info.reward) {
    const reward = document.createElement("span")
    reward.className = "reward"
    reward.textContent = info.reward
    row.append(reward)
  }
  const spacer = document.createElement("span")
  spacer.className = "checkin-spacer"
  row.append(spacer)
  if (info.time) {
    const time = document.createElement("span")
    time.className = "checkin-time"
    time.textContent = info.time
    row.append(time)
  }
  wrap.append(row)
  if (info.message) {
    const message = document.createElement("div")
    message.className = `checkin-msg ${info.tone}`
    message.textContent = info.message
    wrap.append(message)
  }
  return wrap
}

function cardFor(link) {
  const info = checkinViewFor(link)
  const card = document.createElement("article")
  const active = link.id === session.activeId || link.id === checkin.activeId
  card.className = "card" + (link.enabled ? "" : " off") + (active ? " active" : "")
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
  input.disabled = isBusyView()
  input.dataset.act = "toggle"
  input.setAttribute("aria-label", `启用 ${link.name}`)
  const track = document.createElement("i")
  toggle.style.cursor = isBusyView() ? "default" : "pointer"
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
    open.disabled = isBusyView()
    open.textContent = session.opened.has(link.id) ? "再打开" : "打开"
    open.innerHTML = `${svg("external-link", 10)}${session.opened.has(link.id) ? "再打开" : "打开"}`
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
  grip.draggable = !isBusyView()
  grip.dataset.act = "drag"
  grip.setAttribute("aria-label", "拖拽排序，或用上下方向键移动")
  grip.title = "拖拽排序（方向键也可移动）"
  grip.innerHTML =
    '<svg width="9" height="14" viewBox="0 0 10 16" fill="currentColor"><circle cx="3" cy="3" r="1.1"/><circle cx="7" cy="3" r="1.1"/><circle cx="3" cy="8" r="1.1"/><circle cx="7" cy="8" r="1.1"/><circle cx="3" cy="13" r="1.1"/><circle cx="7" cy="13" r="1.1"/></svg>'
  actions.append(edit, remove, grip)

  const checkinRow = checkinRowFor(link, info)
  const checkinActions = checkinActionsFor(link, info)

  if (checkinRow) card.append(top, checkinRow)
  else card.append(top)

  const right = document.createElement("div")
  right.className = "foot-right"
  right.append(actions)
  if (checkinActions) right.append(checkinActions)

  if (session.running) {
    foot.append(left)
  } else {
    foot.append(left, right)
  }
  card.append(foot)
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

function checkinToneFor(link) {
  if (checkin.activeId === link.id && checkin.running) return "active"
  const result = checkin.results[link.id]
  if (result) {
    if (result.state === "claimed" || result.state === "done") return "success"
    if (result.state === "failed") return "danger"
    return "warning"
  }
  const probe = checkin.probes[link.id]
  if (probe?.status === "unreachable") return "danger"
  if (probe?.status === "supported") return hasCredential(link) ? "pending" : "warning"
  return "pending"
}

function checkinWordFor(link, tone) {
  const result = checkin.results[link.id]
  if (result) {
    if (result.state === "claimed") return "已签到"
    if (result.state === "done") return "今日已签过"
    if (result.state === "need_login") return result.expired ? "需重新登录" : "需登录"
    if (result.state === "manual") return "需网页签到"
    if (result.state === "failed") return "失败"
  }
  const probe = checkin.probes[link.id]
  if (!probe) return "探测中"
  if (probe.status === "supported") return hasCredential(link) ? "未签到" : "需登录"
  if (probe.status === "unreachable") return "不可达"
  if (probe.status === "disabled-feature") return "未开放签到"
  if (probe.status === "off") return "接口签到已关闭"
  if (probe.status === "excluded") return "仅打开网页"
  return "仅打开网页"
}

function renderStrip(enabled) {
  const n = Math.max(enabled.length, 1)
  stripEl.style.setProperty("--n", String(n))
  stripLabelsEl.style.setProperty("--n", String(n))
  if (!enabled.length) {
    stripTitleEl.textContent = "今日签到进度"
    stripCountEl.textContent = "0 / 0"
    stripEl.innerHTML = '<div class="strip-empty">还没有启用的站点</div>'
    stripLabelsEl.replaceChildren()
    return
  }
  if (session.running) {
    stripTitleEl.textContent = "本次打开"
    const done = enabled.filter((link) => session.opened.has(link.id)).length
    stripCountEl.textContent = `${done} / ${enabled.length}`
    stripEl.replaceChildren(
      ...enabled.map((link) => {
        const kind =
          link.id === session.activeId ? "active" : session.failed.has(link.id) ? "failed" : session.opened.has(link.id) ? "opened" : ""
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
        const kind =
          link.id === session.activeId ? "active" : session.failed.has(link.id) ? "failed" : session.opened.has(link.id) ? "opened" : ""
        const label = document.createElement("span")
        label.className = "strip-label" + (kind ? ` ${kind}` : "")
        label.textContent = mono(link.name)
        return label
      }),
    )
    return
  }
  stripTitleEl.textContent = "今日签到进度"
  const signed = enabled.filter((link) => ["claimed", "done"].includes(checkin.results[link.id]?.state)).length
  stripCountEl.textContent = `已签 ${signed} / ${enabled.length} · 待处理 ${enabled.length - signed}`
  stripEl.replaceChildren(
    ...enabled.map((link) => {
      const tone = checkinToneFor(link)
      const seg = document.createElement("button")
      seg.type = "button"
      seg.className = `seg ${tone}`
      seg.dataset.id = link.id
      seg.innerHTML = '<span class="fill"></span>'
      const word = checkinWordFor(link, tone)
      seg.title = `${link.name} · ${word}`
      seg.setAttribute("aria-label", `${link.name}：${word}，点击单独打开`)
      return seg
    }),
  )
  stripLabelsEl.replaceChildren(
    ...enabled.map((link) => {
      const tone = checkinToneFor(link)
      const label = document.createElement("span")
      label.className = `strip-label ${tone}`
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
  const adapted = enabled.filter((link) => checkin.probes[link.id]?.status === "supported")
  const signed = enabled.filter((link) => ["claimed", "done"].includes(checkin.results[link.id]?.state)).length
  const pending = enabled.length - signed

  if (bigCountEl.textContent !== String(signed).padStart(2, "0")) bigCountEl.textContent = String(signed).padStart(2, "0")
  bigCountLabelEl.textContent = `今日已签 / ${enabled.length} 站`

  if (checkin.loaded) {
    eyebrowEl.textContent = checkin.description.heroEyebrow || "今天"
  }
  if (!enabled.length) {
    headlineEl.textContent = "先添加一个站点"
  } else if (pending <= 0) {
    headlineEl.textContent = "今天的签到已完成"
  } else {
    headlineEl.textContent = `今天的签到，还有 ${pending} 个站点待处理`
  }

  if (session.running && session.activeId) {
    const active = state.links.find((link) => link.id === session.activeId)
    const done = enabled.filter((link) => session.opened.has(link.id)).length
    sublineEl.textContent = `正在打开 ${Math.min(done + 1, enabled.length)} / ${enabled.length} · ${active ? active.name : ""}`
  } else if (session.running) {
    const done = enabled.filter((link) => session.opened.has(link.id)).length
    sublineEl.textContent = `已打开 ${done} / ${enabled.length}`
  } else if (checkin.running) {
    const active = state.links.find((link) => link.id === checkin.activeId)
    sublineEl.textContent = active ? `正在签到 · ${active.name}` : "正在签到…"
  } else if (checkin.loaded) {
    sublineEl.textContent = checkin.description.heroSubline || ""
  } else {
    sublineEl.textContent = "按清单顺序交给默认浏览器，间隔 400ms。只打开网页，不判断签到结果。"
  }

  if (autoScheduleLabelEl) autoScheduleLabelEl.textContent = checkin.description.scheduleShort || "自动签到设置"

  signAllButton.disabled = isBusyView() || !adapted.length
  signAllButton.innerHTML = checkin.running
    ? '<i class="spin"></i>签到中'
    : `${svg("check-check", 13)}全部签到<span class="n">${adapted.length}</span>`

  openAllButton.disabled = isBusyView() || !enabled.length
  openAllButton.innerHTML = session.running
    ? '<i class="spin"></i>打开中'
    : `${svg("external-link", 13)}全部打开<span class="n">${enabled.length}</span>`

  dataListEl.replaceChildren(
    ...state.groups.map((group) => {
      const option = document.createElement("option")
      option.value = group
      return option
    }),
  )

  renderStrip(enabled)
}

// Import dialog. State lives here (selection set, search term, list rows);
// actions.js drives it through openImport/importSelected and calls sync
// after each change. Selection keys are normalized URLs so a filter change
// or re-render never loses them.
const importSearchEl = document.getElementById("import-search")
const importScopeEl = document.getElementById("import-scope")
const importAllEl = document.getElementById("import-all")
const importClearEl = document.getElementById("import-clear")
const importOutsideEl = document.getElementById("import-outside")
const importAddEl = document.getElementById("import-add")
const importCancelEl = document.getElementById("import-cancel")
const importDialogEl = document.getElementById("import-dialog")

const importView = {
  rows: [], // { key, name, url, off, disabled, box, row }
  chosen: new Set(),
  busy: false,
}

function importMessage(loading, text) {
  const message = document.createElement("div")
  message.className = "message" + (loading ? " busy" : "")
  if (loading) {
    message.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 1-9 9"/></svg>'
  } else {
    message.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>'
  }
  message.append(text)
  return message
}

function importMatches() {
  const q = importSearchEl.value.trim().toLowerCase()
  let matches = 0
  for (const item of importView.rows) {
    item.row.hidden = q
      ? !(item.name.toLowerCase().includes(q) || item.url.toLowerCase().includes(q))
      : false
    if (!item.row.hidden) matches += 1
  }
  return matches
}

function importSync() {
  const matches = importMatches()
  importStatusEl.textContent = importView.rows.length
    ? `找到 ${matches} 个供应商`
    : importStatusEl.textContent
  if (importView.rows.length) {
    importListEl.querySelector(".message")?.remove()
    if (!matches) {
      // Rows stay in the DOM (hidden) so clearing the search restores them.
      importListEl.append(importMessage(false, "没有匹配的供应商"))
    }
  }
  const visible = importView.rows.filter((item) => !item.row.hidden)
  const available = visible.filter((item) => !item.disabled)
  const checked = available.filter((item) => item.box.checked)
  importScopeEl.textContent = importSearchEl.disabled ? "" : `当前可选 ${available.length} 项`
  importOutsideEl.textContent = importView.chosen.size - checked.length
    ? `筛选外已选 ${importView.chosen.size - checked.length} 项`
    : ""
  importAllEl.disabled = importView.busy || !available.length || checked.length === available.length
  importClearEl.disabled = importView.busy || !checked.length
  importAddEl.disabled = importView.busy || !importView.chosen.size
  importAddEl.textContent = `导入选中（${importView.chosen.size}）`
}

function importChoose(item, checked) {
  item.box.checked = checked
  if (checked) importView.chosen.add(item.key)
  else importView.chosen.delete(item.key)
}

export function renderImport(data) {
  if (data?.error) {
    importStatusEl.classList.add("error")
    importStatusEl.textContent = data.error
    importListEl.replaceChildren()
    importSearchEl.disabled = true
    importSync()
    return
  }
  const providers = Array.isArray(data?.providers) ? data.providers : []
  if (!providers.length) {
    importStatusEl.classList.remove("error")
    importStatusEl.textContent = "没有找到可导入的供应商"
    importListEl.replaceChildren()
    importSearchEl.disabled = true
    importSync()
    return
  }
  importStatusEl.classList.remove("error")
  const existing = new Set(state.links.map((link) => normalizeUrl(link.url)))
  importListEl.replaceChildren()
  importView.rows = providers.map((provider) => {
    const url = normalizeUrl(provider.url)
    const row = document.createElement("label")
    row.className = "row"
    const box = document.createElement("input")
    box.type = "checkbox"
    box.value = url
    box.disabled = existing.has(url)
    const copy = document.createElement("span")
    copy.className = "copy"
    const name = document.createElement("span")
    name.className = "name"
    name.textContent = provider.name
    copy.append(name)
    if (provider.off) {
      const tag = document.createElement("span")
      tag.className = "tag off"
      tag.textContent = "已关闭"
      copy.append(tag)
    }
    if (box.disabled) {
      const tag = document.createElement("span")
      tag.className = "tag"
      tag.textContent = "已在清单"
      copy.append(tag)
    }
    const site = document.createElement("span")
    site.className = "url"
    site.textContent = provider.url
    copy.append(site)
    row.append(box, copy)
    importListEl.append(row)
    return { key: url, name: provider.name, url: provider.url, off: provider.off === true, disabled: box.disabled, box, row }
  })
  importSearchEl.disabled = false
  importSync()
  importSearchEl.focus()
}

// Bound by actions.js once: input filters, clicks choose/batch/submit.
export function importWire({ onCancel, onSubmit }) {
  importSearchEl.addEventListener("input", () => {
    importSync()
    importListEl.scrollTop = 0
  })
  importListEl.addEventListener("change", (event) => {
    const item = importView.rows.find((entry) => entry.box === event.target)
    if (item) importChoose(item, item.box.checked)
    importSync()
  })
  for (const [el, on] of [
    [importAllEl, true],
    [importClearEl, false],
  ]) {
    el.addEventListener("click", () => {
      if (el.disabled) return
      for (const item of importView.rows) {
        if (!item.disabled && !item.row.hidden) importChoose(item, on)
      }
      importSync()
      const other = on ? importClearEl : importAllEl
      if (!other.disabled) other.focus()
      else if (el.disabled) el.blur()
    })
  }
  // Matrix §3: Escape closes the dialog even while the search input is
  // non-empty (browsers clear the field first; the dialog still must close).
  importSearchEl.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault()
      onCancel()
    }
  })
  importAddEl.addEventListener("click", onSubmit)
  importCancelEl.addEventListener("click", onCancel)
}

export function importSetBusy(busy) {
  importView.busy = busy
  if (busy) {
    importStatusEl.classList.remove("error")
    importStatusEl.textContent = "正在导入…"
    for (const control of document.querySelectorAll(
      "#import-dialog button, #import-dialog input",
    )) {
      control.disabled = true
    }
    importDialogEl.setAttribute("aria-busy", "true")
  } else {
    importDialogEl.removeAttribute("aria-busy")
    importSearchEl.disabled = importView.rows.length === 0
    importCancelEl.disabled = false
    for (const item of importView.rows) item.box.disabled = item.disabled
    importSync()
  }
}

export function importResetForOpen() {
  importView.chosen.clear()
  importView.rows = []
  importView.busy = false
  importSearchEl.value = ""
  importSearchEl.disabled = true
  importStatusEl.classList.remove("error")
  importStatusEl.textContent = "正在读取…"
  importListEl.replaceChildren(importMessage(true, ""))
  importSync()
}

export function importClearState() {
  importView.chosen.clear()
  importView.rows = []
  importView.busy = false
}

export function importSelectedKeys() {
  return [...importView.chosen]
}

export function importRowFor(key) {
  return importView.rows.find((item) => item.key === key)
}

// Load failure: error status, empty list, search disabled until reopened.
export function importShowError(message) {
  importStatusEl.classList.add("error")
  importStatusEl.textContent = message
  importListEl.replaceChildren()
  importSearchEl.disabled = true
  importSync()
}

export function importStatusReady() {
  importStatusEl.classList.remove("error")
}

export function importStatusText(text) {
  importStatusEl.textContent = text
}

// All selected providers turned out to be already in the list: disable and
// uncheck those rows, clear the stale selection, then refresh the buttons.
export function importMarkAllExisting() {
  const selected = [...importView.chosen]
  for (const item of importView.rows) {
    if (selected.includes(item.key)) {
      item.box.checked = false
      item.box.disabled = true
    }
  }
  importClearState()
  importSync()
}
