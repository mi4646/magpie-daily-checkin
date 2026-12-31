// HTTP actions, open flow and form handlers. Each public function mutates
// store state then triggers a render through the callback supplied at init.
import {
  state,
  session,
  checkin,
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
import {
  toast,
  toastWithUndo,
  renderImport,
  importWire,
  importSetBusy,
  importResetForOpen,
  importClearState,
  importMarkAllExisting,
  importSelectedKeys,
  importRowFor,
  importShowError,
  importStatusReady,
  importStatusText,
} from "./view.js"
import { editIsDirty } from "./edit-draft.js"
import {
  beijingClock,
  scheduleDraftPreview,
  shiftTime,
  timeToMinutes,
  validateScheduleDraft,
} from "./schedule-draft.js"

export function isBusy() {
  return session.running || checkin.running || Boolean(checkin.login)
}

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
    if (response.status === 403 && message.includes("令牌无效")) {
      location.reload()
      throw new Error("页面已更新，正在刷新…")
    }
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
  if (isBusy()) return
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
  if (isBusy()) return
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
  if (isBusy()) return
  const before = snapshot()
  link.enabled = checked
  if (!checked) {
    session.opened.delete(link.id)
    session.failed.delete(link.id)
  }
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
  if (checked && state.links.find((item) => item.id === link.id)?.enabled) {
    void probeOne(link, { force: false, quiet: true })
  }
}

export async function move(link, delta) {
  if (isBusy()) return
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
  if (isBusy() || draggedId === targetId) return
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
  if (isBusy()) return
  session.editingId = link.id
  renderNow()
  requestAnimationFrame(() => {
    const input = document.querySelector(`.card[data-id="${link.id}"] [data-field="name"]`)
    if (input) input.focus()
  })
}

const discardDialog = document.getElementById("discard-dialog")
let pendingDiscard = null

function editingForm() {
  if (!session.editingId) return null
  const card = [...document.querySelectorAll(".card")].find((node) => node.dataset.id === session.editingId)
  return card?.querySelector(".edit-form") || null
}

export function hasUnsavedEdit() {
  const form = editingForm()
  const link = state.links.find((item) => item.id === session.editingId)
  if (!form || !link) return false
  const value = (key) => form.querySelector(`[data-field="${key}"]`)?.value ?? ""
  return editIsDirty(link, {
    name: value("name"),
    group: value("group"),
    url: value("url"),
    note: value("note"),
    checkinMode: value("checkinMode"),
  })
}

export function confirmDiscardEdit(onDiscard) {
  if (!discardDialog || discardDialog.open) return
  pendingDiscard = onDiscard
  discardDialog.showModal()
}

export function resolveDiscardEdit(confirmed) {
  if (!discardDialog?.open) return
  const action = pendingDiscard
  pendingDiscard = null
  discardDialog.close()
  if (confirmed && action) action()
}

export function cancelEdit() {
  if (!session.editingId) return
  if (hasUnsavedEdit()) {
    confirmDiscardEdit(() => {
      session.editingId = null
      renderNow()
    })
    return
  }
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
  const checkinMode = field("checkinMode") || link.checkinMode || "auto"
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
  const previousUrl = link.url
  const previousMode = link.checkinMode || "auto"
  Object.assign(link, { name, url: url.href, group, note, checkinMode })
  if (!state.groups.includes(group)) state.groups.push(group)
  session.editingId = null
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
  if (url.href !== previousUrl || checkinMode !== previousMode) {
    await probeOne(link, { force: true, quiet: true })
  }
}

export async function deleteLink(link) {
  if (isBusy()) return
  const before = snapshot()
  const index = state.links.indexOf(link)
  if (index < 0) return
  state.links = state.links.filter((item) => item.id !== link.id)
  cleanupGroups()
  session.opened.delete(link.id)
  session.failed.delete(link.id)
  delete checkin.probes[link.id]
  delete checkin.results[link.id]
  delete checkin.credentials[link.id]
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
    void refreshCheckin()
  })
  await save(before)
  void refreshCheckin()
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
  const link = { id: newId(), name, url: url.href, group, note, enabled: true, checkinMode: "auto" }
  state.links.push(link)
  if (!state.groups.includes(group)) state.groups.push(group)
  addDialog.close()
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
  void probeOne(link, { quiet: true })
}

const importDialog = document.getElementById("import-dialog")
// Late responses must not overwrite a newer open: each open bumps the
// generation and only the matching generation may render or close.
let importGeneration = 0
let importWired = false
let importBusy = false

export function importSubmitting() {
  return importBusy
}

function wireImport() {
  if (importWired) return
  importWired = true
  importWire({
    onCancel: () => {
      if (!importBusy) importDialog.close()
    },
    onSubmit: () => importSelected(),
  })
}

export async function openImport() {
  wireImport()
  const current = ++importGeneration
  importClearState()
  importResetForOpen()
  importDialog.showModal()
  try {
    const data = await loadProviders()
    if (current !== importGeneration || !importDialog.open) return
    renderImport(data)
  } catch (error) {
    if (current !== importGeneration || !importDialog.open) return
    importShowError(`读取失败：${error.message}`)
  }
}

export async function importSelected() {
  if (importBusy || !importDialog.open) return
  const selected = importSelectedKeys()
  if (!selected.length) {
    toast("没有选中供应商", true)
    return
  }
  importBusy = true
  importSetBusy(true)
  await Promise.resolve()
  // Re-dedupe at submit time against the current list (GWT-06a).
  const existing = new Set(state.links.map((link) => normalizeUrl(link.url)))
  const batch = selected.filter((url) => !existing.has(normalizeUrl(url)))
  if (!batch.length) {
    importBusy = false
    importSetBusy(false)
    importMarkAllExisting()
    importStatusReady()
    importStatusText("选中的供应商已在清单里")
    return
  }
  const before = snapshot()
  const group = state.groups[0] || DEFAULT_GROUP
  for (const url of batch) {
    const item = importRowFor(url)
    state.links.push({
      id: newId(),
      name: item?.name || url,
      url,
      group,
      note: "",
      enabled: true,
      checkinMode: "auto",
    })
    existing.add(url)
  }
  importDialog.close()
  state.links = sortLinks(state.links)
  renderNow()
  await save(before)
  importBusy = false
  importClearState()
  // save() already rolled back and toasted on failure; only report success
  // when the links actually persisted.
  if (state.links.some((link) => link.url === batch[batch.length - 1])) {
    toast(`已导入 ${batch.length} 个供应商`)
    void probeAll()
  }
}

const scheduleDialog = document.getElementById("schedule-dialog")
const scheduleForm = document.getElementById("schedule-form")
const scheduleEnabled = document.getElementById("schedule-enabled")
const scheduleStart = document.getElementById("window-start")
const scheduleEnd = document.getElementById("window-end")
const scheduleFixed = document.getElementById("fixed-time")
const randomFields = document.getElementById("random-fields")
const fixedFields = document.getElementById("fixed-fields")
const nextRunEl = document.getElementById("next-run")
const nextRunTextEl = document.getElementById("next-run-text")
const scheduleNoteEl = document.getElementById("schedule-note")
const scheduleNoteTextEl = document.getElementById("schedule-note-text")
const scheduleFeedbackEl = document.getElementById("schedule-feedback")
const scheduleFeedbackTextEl = document.getElementById("schedule-feedback-text")
const timeErrorEl = document.getElementById("time-error")
const timeErrorTextEl = document.getElementById("time-error-text")
const timePickerEl = document.getElementById("time-picker")
const pickerHourEl = document.getElementById("picker-hour")
const pickerMinuteEl = document.getElementById("picker-minute")
const pickerChips = [...document.querySelectorAll("#time-picker [data-preset]")]
const scheduleTimeBoxes = [...document.querySelectorAll("#schedule-dialog .time-box")]
const scheduleOpenButtons = [...document.querySelectorAll("[data-time-open]")]
const scheduleCloseBtn = document.getElementById("schedule-close")
const scheduleCancelBtn = document.getElementById("schedule-cancel")
const scheduleSaveBtn = document.getElementById("schedule-save")
const scheduleParticipantsEl = document.getElementById("schedule-participants")
const scheduleTurnstile = document.getElementById("schedule-turnstile")
const loginDialog = document.getElementById("login-dialog")
const loginTitleEl = document.getElementById("login-title")
const loginHostEl = document.getElementById("login-host")
const loginAddressEl = document.getElementById("login-address")
const loginTimerEl = document.getElementById("login-timer")
const loginConfirmBtn = document.getElementById("login-confirm")

let scheduleDialogMode = "random"
let scheduleSaveState = "idle"
let pickerFieldId = "fixed-time"

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function applyCheckinSnapshot(data) {
  if (!data) return
  checkin.loaded = true
  if (data.settings) checkin.settings = data.settings
  if (typeof data.turnstileAuto === "boolean") checkin.turnstileAuto = data.turnstileAuto
  if (data.description) checkin.description = data.description
  checkin.probes = data.probes || {}
  checkin.results = data.results || {}
  checkin.credentials = data.credentials || {}
  if (Array.isArray(data.adapterOptions)) checkin.adapterOptions = data.adapterOptions
  if (data.today) checkin.today = data.today
  checkin.auto = data.auto || null
}

function hasCredential(link) {
  return Boolean(checkin.credentials[link.id])
}

let syncingManual = false

async function syncManualCheckin() {
  if (syncingManual || isBusy()) return
  if (!Object.values(checkin.results || {}).some((item) => item?.state === "manual")) return
  syncingManual = true
  const before = { ...(checkin.results || {}) }
  try {
    const data = await api("POST", "/api/checkin/sync")
    if (isBusy()) return
    applyCheckinSnapshot(data)
    if (!session.editingId && !checkin.login && !(scheduleDialog && scheduleDialog.open)) renderNow()
    const synced = []
    for (const [id, result] of Object.entries(checkin.results || {})) {
      if (before[id]?.state !== "manual" || result?.state !== "done") continue
      const link = state.links.find((item) => item.id === id)
      const reward = result.reward ? ` +${String(result.reward).replace(/^\+/, "")}` : ""
      synced.push(`${link?.name || "站点"}${reward}`)
    }
    if (synced.length) toast(`网页签到已同步：${synced.join("；")}`)
  } catch {
    /* keep the manual state; the next refresh retries */
  } finally {
    syncingManual = false
  }
}

export async function loadCheckin() {
  const data = await api("GET", "/api/checkin")
  applyCheckinSnapshot(data)
  renderNow()
  void syncManualCheckin()
  return data
}

export async function refreshCheckin() {
  const data = await api("GET", "/api/checkin")
  applyCheckinSnapshot(data)
  if (!session.editingId && !checkin.login && !(scheduleDialog && scheduleDialog.open)) renderNow()
  void syncManualCheckin()
  return data
}

export async function probeAll() {
  if (checkin.probing) return
  checkin.probing = true
  if (!session.editingId) renderNow()
  try {
    const data = await api("POST", "/api/checkin/probe", { force: false })
    applyCheckinSnapshot(data)
  } catch (error) {
    toast(`探测失败：${error.message}`, true)
  } finally {
    checkin.probing = false
    if (!session.editingId) renderNow()
  }
}

export async function probeOne(link, { force = true, quiet = false } = {}) {
  if (checkin.probingIds.has(link.id)) return
  checkin.probingIds.add(link.id)
  if (!session.editingId) renderNow()
  try {
    const data = await api("POST", "/api/checkin/probe", { id: link.id, force })
    applyCheckinSnapshot(data)
  } catch (error) {
    if (!quiet) toast(`重新探测失败：${error.message}`, true)
  } finally {
    checkin.probingIds.delete(link.id)
    if (!session.editingId) renderNow()
  }
}

export async function reprobeOne(link) {
  await probeOne(link, { force: true })
}

function announceOutcome(link, outcome) {
  if (!outcome) {
    toast(`${link.name} 签到未执行`, true)
    return
  }
  const reward = outcome.reward ? ` 领到 +${String(outcome.reward).replace(/^\+/, "")}` : ""
  if (outcome.state === "claimed") toast(`签到成功：${link.name}${reward}`)
  else if (outcome.state === "done") toast(`${link.name} 今日已签过${reward}`)
  else if (outcome.state === "manual") toast(`${link.name}：${outcome.message || "请在网页签到"}`, true)
  else if (outcome.state === "need_login") {
    toast(outcome.expired ? `${link.name} 登录已过期，请重新登录` : `${link.name} 需要登录`, true)
  } else toast(`${link.name} 签到失败：${outcome.message || "未知错误"}`, true)
}

async function executeSign(link, { promptLogin = true } = {}) {
  checkin.running = true
  checkin.activeId = link.id
  renderNow()
  let outcome = null
  try {
    const res = await api("POST", "/api/checkin/run", { ids: [link.id] })
    applyCheckinSnapshot(res.snapshot)
    outcome = res.results?.[link.id]
  } catch (error) {
    outcome = { state: "failed", message: error.message }
  }
  checkin.running = false
  checkin.activeId = null
  renderNow()
  if (outcome?.state === "need_login" && promptLogin) {
    const ok = await doLogin(link)
    if (ok) return executeSign(link, { promptLogin: false })
    return
  }
  announceOutcome(link, outcome)
}

export async function signOne(link) {
  if (isBusy() || !link.enabled) return
  if (!hasCredential(link)) {
    const ok = await doLogin(link)
    if (ok) await executeSign(link, { promptLogin: false })
    return
  }
  await executeSign(link, { promptLogin: true })
}

export async function signAll() {
  if (isBusy()) return
  const targets = state.links.filter(
    (link) => link.enabled && checkin.probes[link.id]?.status === "supported",
  )
  if (!targets.length) {
    toast("没有可签到的站点", true)
    return
  }
  checkin.running = true
  let claimed = 0
  let done = 0
  let failed = 0
  let needLogin = 0
  let manual = 0
  renderNow()
  try {
    for (let index = 0; index < targets.length; index += 1) {
      const link = targets[index]
      checkin.activeId = link.id
      renderNow()
      try {
        const res = await api("POST", "/api/checkin/run", { ids: [link.id] })
        applyCheckinSnapshot(res.snapshot)
        const outcome = res.results?.[link.id]
        if (outcome?.state === "claimed") claimed += 1
        else if (outcome?.state === "done") done += 1
        else if (outcome?.state === "need_login") needLogin += 1
        else if (outcome?.state === "manual") manual += 1
        else if (outcome?.state === "failed") failed += 1
      } catch (error) {
        failed += 1
        toast(`${link.name} 签到失败：${error.message}`, true)
      }
      checkin.activeId = null
      renderNow()
      if (index < targets.length - 1) await sleep(1000 + Math.floor(Math.random() * 2001))
    }
  } finally {
    checkin.running = false
    checkin.activeId = null
    renderNow()
  }
  const parts = []
  if (claimed) parts.push(`已签 ${claimed}`)
  if (done) parts.push(`已签过 ${done}`)
  if (needLogin) parts.push(`需登录 ${needLogin}`)
  if (manual) parts.push(`需网页签到 ${manual}`)
  if (failed) parts.push(`失败 ${failed}`)
  toast(parts.length ? `签到完成：${parts.join("，")}` : "签到完成", failed > 0 || needLogin > 0)
}

function updateLoginTimer(active) {
  if (!loginTimerEl) return
  const seconds = Math.max(0, Math.floor((Date.now() - active.startedAt) / 1000))
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0")
  const ss = String(seconds % 60).padStart(2, "0")
  loginTimerEl.textContent = `等待登录… ${mm}:${ss}`
}

function showLoginDialog(link) {
  if (loginTitleEl) loginTitleEl.textContent = `登录 ${link.name}`
  if (loginHostEl) loginHostEl.textContent = hostOf(link.url)
  if (loginAddressEl) loginAddressEl.textContent = `${hostOf(link.url)}/login`
  if (loginTimerEl) loginTimerEl.textContent = "等待登录… 00:00"
  if (loginConfirmBtn) {
    loginConfirmBtn.disabled = false
    loginConfirmBtn.textContent = "我已完成登录"
  }
  if (loginDialog && !loginDialog.open) loginDialog.showModal()
}

function closeLoginDialog() {
  if (loginDialog?.open) loginDialog.close()
}

async function doLogin(link) {
  if (isBusy()) return false
  const active = { linkId: link.id, startedAt: Date.now(), cancelled: false, timer: 0 }
  checkin.login = active
  showLoginDialog(link)
  active.timer = setInterval(() => {
    if (checkin.login === active && !active.confirming) updateLoginTimer(active)
  }, 1000)
  renderNow()
  try {
    const data = await api("POST", "/api/checkin/login", { id: link.id })
    if (active.cancelled) return false
    applyCheckinSnapshot(data)
    closeLoginDialog()
    toast(`已登录 ${link.name}`)
    return true
  } catch (error) {
    if (active.cancelled) return false
    closeLoginDialog()
    toast(`登录失败：${error.message}`, true)
    return false
  } finally {
    clearInterval(active.timer)
    if (checkin.login === active) checkin.login = null
    renderNow()
  }
}

export async function loginOne(link) {
  if (isBusy()) return
  if (checkin.probes[link.id]?.status !== "supported") {
    toast("该站点当前不支持接口签到", true)
    return
  }
  await doLogin(link)
}

export async function confirmLogin() {
  const active = checkin.login
  if (!active || active.confirming) return
  active.confirming = true
  if (loginConfirmBtn) {
    loginConfirmBtn.disabled = true
    loginConfirmBtn.textContent = "正在读取…"
  }
  if (loginTimerEl) loginTimerEl.textContent = "正在读取登录状态…"
  try {
    const data = await api("POST", "/api/checkin/login/confirm", { id: active.linkId })
    if (checkin.login !== active) return
    if (!data.confirmed) {
      active.confirming = false
      if (loginConfirmBtn) {
        loginConfirmBtn.disabled = false
        loginConfirmBtn.textContent = "我已完成登录"
      }
      updateLoginTimer(active)
      toast("登录窗口尚未就绪，请稍候再试", true)
    }
  } catch (error) {
    if (checkin.login !== active) return
    active.confirming = false
    if (loginConfirmBtn) {
      loginConfirmBtn.disabled = false
      loginConfirmBtn.textContent = "我已完成登录"
    }
    updateLoginTimer(active)
    toast(`读取登录状态失败：${error.message}`, true)
  }
}

export async function cancelLogin() {
  const active = checkin.login
  if (!active) return
  active.cancelled = true
  clearInterval(active.timer)
  checkin.login = null
  closeLoginDialog()
  renderNow()
  try {
    await api("POST", "/api/checkin/login/cancel", { id: active.linkId })
  } catch {
    /* the dialog is already gone */
  }
}

export async function clearCredential(link) {
  if (isBusy()) return
  try {
    const data = await api("POST", "/api/checkin/credential/clear", { id: link.id })
    applyCheckinSnapshot(data)
    renderNow()
    toast("已清除登录凭据")
  } catch (error) {
    toast(`清除失败：${error.message}`, true)
  }
}

function scheduleDraft() {
  return {
    enabled: scheduleEnabled.checked,
    mode: scheduleDialogMode,
    fixedTime: scheduleFixed.value,
    windowStart: scheduleStart.value,
    windowEnd: scheduleEnd.value,
  }
}

function autoRanToday() {
  return Boolean(checkin.auto?.day && checkin.today?.date && checkin.auto.day === checkin.today.date)
}

function syncScheduleNote() {
  if (!scheduleNoteEl) return
  const show = scheduleEnabled.checked && autoRanToday()
  scheduleNoteEl.hidden = !show
  if (!show) return
  const at = beijingClock(checkin.auto.finishedAt || checkin.auto.startedAt)
  scheduleNoteTextEl.textContent = `今天 ${at} 已自动执行 · 新时间明天生效`
}

function showNextRun() {
  if (nextRunEl) nextRunEl.hidden = false
  if (scheduleFeedbackEl) scheduleFeedbackEl.hidden = true
}

function showScheduleFeedback(tone, message) {
  if (!scheduleFeedbackEl) return
  if (nextRunEl) nextRunEl.hidden = true
  scheduleFeedbackEl.hidden = false
  scheduleFeedbackEl.className = `status-bar ${tone}`
  scheduleFeedbackTextEl.textContent = message
}

function clearScheduleSaveState() {
  if (scheduleSaveState === "saving") return
  if (scheduleSaveState !== "idle") {
    scheduleSaveState = "idle"
    if (scheduleSaveBtn) scheduleSaveBtn.textContent = "保存"
  }
  showNextRun()
}

function setScheduleLocked(locked) {
  if (!scheduleForm) return
  for (const control of scheduleForm.querySelectorAll(
    ".enable-row input, .segment, .time-box input, .time-open, .preset-chip, .step-btn, #picker-done, #schedule-cancel, #schedule-close",
  )) {
    control.disabled = locked
  }
  if (scheduleSaveBtn) scheduleSaveBtn.disabled = locked
}

function syncPicker() {
  const input = document.getElementById(pickerFieldId)
  const minutes = timeToMinutes(input?.value) ?? 0
  if (pickerHourEl) pickerHourEl.textContent = String(Math.floor(minutes / 60)).padStart(2, "0")
  if (pickerMinuteEl) pickerMinuteEl.textContent = String(minutes % 60).padStart(2, "0")
  for (const chip of pickerChips) chip.classList.toggle("active", chip.dataset.preset === input?.value)
}

export function openTimePicker(fieldId) {
  if (!timePickerEl || scheduleSaveState === "saving") return
  pickerFieldId = fieldId
  clearScheduleSaveState()
  timePickerEl.hidden = false
  for (const box of scheduleTimeBoxes) box.classList.toggle("open", box.dataset.field === fieldId)
  for (const button of scheduleOpenButtons) {
    button.setAttribute("aria-expanded", button.dataset.timeOpen === fieldId ? "true" : "false")
  }
  updateSchedulePreview()
}

export function closeTimePicker() {
  if (!timePickerEl) return
  timePickerEl.hidden = true
  for (const box of scheduleTimeBoxes) box.classList.remove("open")
  for (const button of scheduleOpenButtons) button.setAttribute("aria-expanded", "false")
}

export function toggleTimePicker(fieldId) {
  if (scheduleSaveState === "saving") return
  if (!timePickerEl?.hidden && pickerFieldId === fieldId) closeTimePicker()
  else openTimePicker(fieldId)
}

export function handlePickerClick(event) {
  const control = event.target.closest("[data-preset],[data-step]")
  if (!control || scheduleSaveState === "saving") return
  const input = document.getElementById(pickerFieldId)
  if (!input) return
  if (control.dataset.preset) input.value = control.dataset.preset
  else input.value = shiftTime(input.value, Number(control.dataset.step))
  clearScheduleSaveState()
  updateSchedulePreview()
}

export function updateSchedulePreview(event) {
  if (!nextRunTextEl) return
  if (event?.target) clearScheduleSaveState()
  const draft = scheduleDraft()
  const error = validateScheduleDraft(draft)
  for (const box of scheduleTimeBoxes) {
    box.classList.toggle("invalid", Boolean(error && box.dataset.field === error.field))
  }
  if (timeErrorEl) {
    timeErrorEl.hidden = !error
    if (error) timeErrorTextEl.textContent = error.message
  }
  if (scheduleSaveState === "idle" || scheduleSaveState === "error") {
    if (scheduleSaveBtn) scheduleSaveBtn.disabled = Boolean(error)
  }
  if (scheduleSaveState !== "saved" && scheduleSaveState !== "error") {
    if (nextRunEl) nextRunEl.hidden = Boolean(error)
    nextRunTextEl.textContent = scheduleDraftPreview(draft, {
      nowMs: Date.now(),
      auto: checkin.auto,
      todayDate: checkin.today?.date || "",
    })
    syncScheduleNote()
  }
  syncPicker()
}

export function setScheduleMode(mode) {
  scheduleDialogMode = mode === "fixed" ? "fixed" : "random"
  for (const button of scheduleDialog.querySelectorAll("[data-mode]")) {
    const active = button.dataset.mode === scheduleDialogMode
    button.classList.toggle("active", active)
    button.setAttribute("aria-selected", active ? "true" : "false")
  }
  if (randomFields) randomFields.hidden = scheduleDialogMode !== "random"
  if (fixedFields) fixedFields.hidden = scheduleDialogMode !== "fixed"
  closeTimePicker()
  clearScheduleSaveState()
  updateSchedulePreview()
}

export function openScheduleDialog() {
  const settings = checkin.settings
  scheduleSaveState = "idle"
  scheduleEnabled.checked = settings.enabled !== false
  scheduleStart.value = settings.windowStart || "08:00"
  scheduleEnd.value = settings.windowEnd || "10:00"
  scheduleFixed.value = settings.fixedTime || "08:00"
  if (scheduleTurnstile) scheduleTurnstile.checked = checkin.turnstileAuto === true
  if (scheduleSaveBtn) scheduleSaveBtn.textContent = "保存"
  if (scheduleCancelBtn) scheduleCancelBtn.disabled = false
  if (scheduleCloseBtn) scheduleCloseBtn.disabled = false
  showNextRun()
  setScheduleMode(settings.mode === "fixed" ? "fixed" : "random")
  const supported = state.links.filter(
    (link) => link.enabled && checkin.probes[link.id]?.status === "supported",
  ).length
  if (scheduleParticipantsEl) {
    scheduleParticipantsEl.textContent = `${supported} 个已适配 · 自动跳过需登录`
  }
  if (scheduleDialog && !scheduleDialog.open) scheduleDialog.showModal()
}

export function closeScheduleDialog() {
  if (scheduleSaveState === "saving") return
  closeTimePicker()
  if (scheduleDialog?.open) scheduleDialog.close()
}

function scheduleSavedMessage(data) {
  const next = data?.description?.nextRunText || ""
  if (!next || next === "自动签到已关闭") return "已保存 · 自动签到已关闭"
  if (autoRanToday()) {
    const at = beijingClock(checkin.auto.finishedAt || checkin.auto.startedAt)
    return `已保存 · 今天 ${at} 已执行，下次执行 ${next}`
  }
  return `已保存 · 下次执行 ${next}`
}

export async function saveSchedule(event) {
  event?.preventDefault?.()
  if (scheduleSaveState === "saved") {
    closeScheduleDialog()
    return
  }
  if (scheduleSaveState === "saving") return
  const draft = scheduleDraft()
  const error = validateScheduleDraft(draft)
  if (error) {
    clearScheduleSaveState()
    updateSchedulePreview()
    return
  }
  const turnstileAuto = scheduleTurnstile?.checked === true
  scheduleSaveState = "saving"
  closeTimePicker()
  showNextRun()
  nextRunTextEl.textContent = "正在保存设置…"
  syncScheduleNote()
  if (scheduleSaveBtn) {
    scheduleSaveBtn.disabled = true
    scheduleSaveBtn.innerHTML = '<i class="spin"></i>保存中…'
  }
  setScheduleLocked(true)
  try {
    const data = await api("POST", "/api/checkin/settings", {
      enabled: draft.enabled,
      mode: draft.mode,
      fixedTime: draft.fixedTime,
      windowStart: draft.windowStart,
      windowEnd: draft.windowEnd,
      turnstileAuto,
    })
    applyCheckinSnapshot(data)
    renderNow()
    scheduleSaveState = "saved"
    setScheduleLocked(false)
    if (scheduleNoteEl) scheduleNoteEl.hidden = true
    showScheduleFeedback("success", scheduleSavedMessage(data))
    if (scheduleSaveBtn) {
      scheduleSaveBtn.textContent = "完成"
      scheduleSaveBtn.disabled = false
    }
  } catch (error) {
    scheduleSaveState = "error"
    setScheduleLocked(false)
    if (scheduleSaveBtn) {
      scheduleSaveBtn.textContent = "重试"
      scheduleSaveBtn.disabled = false
    }
    showScheduleFeedback("danger", `保存失败：${error.message}`)
  }
}
