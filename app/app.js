// Entry point: host theme/tokens, event wiring, initial load.
import { state, session, canReorder } from "./lib/store.js"
import { render, toast } from "./lib/view.js"
import {
  load,
  onRender,
  openAll,
  openOne,
  move,
  reorder,
  toggleEnabled,
  startEdit,
  cancelEdit,
  saveEdit,
  hasUnsavedEdit,
  confirmDiscardEdit,
  resolveDiscardEdit,
  deleteLink,
  openAddDialog,
  submitAdd,
  openImport,
  importSelected,
  importSubmitting,
  isBusy,
  loadCheckin,
  refreshCheckin,
  probeAll,
  signAll,
  signOne,
  loginOne,
  reprobeOne,
  clearCredential,
  cancelLogin,
  confirmLogin,
  openScheduleDialog,
  closeScheduleDialog,
  setScheduleMode,
  saveSchedule,
  updateSchedulePreview,
  openTimePicker,
  toggleTimePicker,
  closeTimePicker,
  handlePickerClick,
} from "./lib/actions.js"

const params = new URLSearchParams(location.search)
const theme = params.get("theme")
const dark = theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches)
document.documentElement.dataset.theme = dark ? "dark" : "light"

// Magpie hands the current theme's tokens to the sandbox page before it
// navigates here. Only the accent and font are applied: the surfaces below
// are the plugin's own, while the accent keeps following the host.
const HOST_TOKENS = {
  accent: "--accent",
  "accent-soft": "--accent-dim",
  accentSoft: "--accent-dim",
  font: "--font",
  code: "--code",
}

const HOST_TOKEN_VARS = [...new Set(Object.values(HOST_TOKENS))]

function applyHostTokens(raw) {
  if (!raw) return
  let tokens = raw
  if (typeof raw === "string") {
    try {
      tokens = JSON.parse(raw)
    } catch {
      return
    }
  }
  if (!tokens || typeof tokens !== "object") return
  for (const cssVar of HOST_TOKEN_VARS) document.documentElement.style.removeProperty(cssVar)
  for (const [key, cssVar] of Object.entries(HOST_TOKENS)) {
    const value = tokens[key]
    if (typeof value !== "string" || value.length > 160) continue
    if (/[;{}<>\\]|url\s*\(/i.test(value)) continue
    if (!/^(?:#[0-9a-f]{3,8}|rgba?\([0-9.,\s%]+\)|hsla?\([0-9.,\s%]+\)|[a-z-]+|[-\w\s,"'.]+)$/i.test(value)) continue
    document.documentElement.style.setProperty(cssVar, value)
  }
}


function accentTextFor(color) {
  let hex = String(color || "").trim()
  if (/^#[0-9a-f]{3}$/i.test(hex)) hex = "#" + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3]
  let rgb = null
  const short = hex.match(/^#([0-9a-f]{6})$/i)
  if (short) {
    const value = parseInt(short[1], 16)
    rgb = [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  } else {
    const parts = hex.match(/^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i)
    if (parts) rgb = [Number(parts[1]), Number(parts[2]), Number(parts[3])]
  }
  if (!rgb) return null
  const channel = (value) => {
    const v = value / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  const luminance = 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
  const white = 1.05 / (luminance + 0.05)
  const dark = (luminance + 0.05) / (0.0033 + 0.05)
  return white >= dark ? "#ffffff" : "#0a0a0a"
}

function syncAccentText() {
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#0a84ff"
  const fg = accentTextFor(accent)
  if (fg) document.documentElement.style.setProperty("--accent-fg", fg)
}

function applyHostTheme(next) {
  if (!next || typeof next !== "object") return
  document.documentElement.dataset.theme = next.dark ? "dark" : "light"
  applyHostTokens(next.tokens)
  syncAccentText()
}

// Magpie keeps pushing theme changes to this frame after boot.js navigated
// it to the local service.
addEventListener("message", (event) => {
  if (event.source !== parent) return
  const message = event.data
  if (!message || message.magpie !== 1 || message.event !== "theme") return
  applyHostTheme(message.data)
})

applyHostTokens(params.get("tokens"))
syncAccentText()

const now = new Date()
const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"]
const month = now.getMonth() + 1
const day = now.getDate()
document.getElementById("today").textContent = `${month}月${day}日 · ${weekdays[now.getDay()]}`
document.getElementById("eyebrow").textContent = `今天 · ${String(month).padStart(2, "0")}.${String(day).padStart(2, "0")}`

onRender(render)

const groupsEl = document.getElementById("groups")
const stripEl = document.getElementById("strip")
const addDialog = document.getElementById("add-dialog")
const addForm = document.getElementById("add-form")
const importDialog = document.getElementById("import-dialog")

groupsEl.addEventListener("click", (event) => {
  const control = event.target.closest("[data-act]")
  if (!control) {
    if (isBusy() || event.target.closest("input,label,button,.edit-form,.switch,.checkin-wrap,.foot-right")) return
    const card = event.target.closest(".card")
    if (!card) return
    const link = state.links.find((item) => item.id === card.dataset.id)
    if (link) openOne(link)
    return
  }
  const card = control.closest(".card")
  const link = card ? state.links.find((item) => item.id === card.dataset.id) : null
  if (!link) return
  const act = control.dataset.act
  if (act === "open") return openOne(link)
  if (act === "sign") return signOne(link)
  if (act === "login") return loginOne(link)
  if (act === "reprobe") return reprobeOne(link)
  if (act === "clear-credential") return clearCredential(link)
  if (act === "edit") return startEdit(link)
  if (act === "cancel") return cancelEdit()
  if (act === "save") return saveEdit(card)
  if (act === "delete") return deleteLink(link)
})

groupsEl.addEventListener("change", (event) => {
  const control = event.target.closest('[data-act="toggle"]')
  if (!control) return
  const card = control.closest(".card")
  const link = card ? state.links.find((item) => item.id === card.dataset.id) : null
  if (link) toggleEnabled(link, control.checked)
})

let replayingEditDismiss = false

document.addEventListener(
  "click",
  (event) => {
    if (replayingEditDismiss || !session.editingId) return
    const target = event.target instanceof Element ? event.target : null
    if (!target || target.closest(".edit-form, dialog")) return
    const openEditedCard =
      target.closest(".card")?.dataset.id === session.editingId &&
      !target.closest("[data-act], input, label, button, .switch, .checkin-wrap, .foot-right")
    const replayTarget = target.closest("button, input, select, textarea, label.switch") || target

    if (hasUnsavedEdit()) {
      event.preventDefault()
      event.stopPropagation()
      confirmDiscardEdit(() => {
        session.editingId = null
        if (!openEditedCard) {
          replayingEditDismiss = true
          try {
            replayTarget.click()
          } finally {
            replayingEditDismiss = false
          }
        }
        if (session.editingId === null) render()
      })
      return
    }
    session.editingId = null
    if (openEditedCard) {
      event.preventDefault()
      event.stopPropagation()
      render()
      return
    }
    setTimeout(() => {
      if (session.editingId === null) render()
    }, 0)
  },
  true,
)

groupsEl.addEventListener("keydown", (event) => {
  const grip = event.target.closest(".grip")
  if (!grip || isBusy()) return
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return
  event.preventDefault()
  const card = grip.closest(".card")
  const link = card ? state.links.find((item) => item.id === card.dataset.id) : null
  if (!link) return
  const id = link.id
  move(link, event.key === "ArrowUp" ? -1 : 1)
  requestAnimationFrame(() => {
    const next = groupsEl.querySelector(`.card[data-id="${id}"] .grip`)
    if (next) next.focus()
  })
})

let dragId = null
groupsEl.addEventListener("dragstart", (event) => {
  const grip = event.target.closest(".grip")
  if (!grip || isBusy()) {
    event.preventDefault()
    return
  }
  const card = grip.closest(".card")
  dragId = card?.dataset.id || null
  if (card) card.classList.add("dragging")
  event.dataTransfer.effectAllowed = "move"
  event.dataTransfer.setData("text/plain", dragId || "")
})

groupsEl.addEventListener("dragover", (event) => {
  const target = event.target.closest(".card")
  if (!dragId || !target) return
  const dragged = state.links.find((link) => link.id === dragId)
  const landing = state.links.find((link) => link.id === target.dataset.id)
  if (target.dataset.id === dragId || !canReorder(dragged, landing)) {
    for (const card of groupsEl.querySelectorAll(".card")) card.classList.remove("drop-target")
    return
  }
  event.preventDefault()
  event.dataTransfer.dropEffect = "move"
  for (const card of groupsEl.querySelectorAll(".card")) {
    card.classList.toggle("drop-target", card === target)
  }
})

groupsEl.addEventListener("drop", (event) => {
  const target = event.target.closest(".card")
  for (const card of groupsEl.querySelectorAll(".card")) card.classList.remove("drop-target", "dragging")
  if (!dragId || !target) {
    dragId = null
    return
  }
  event.preventDefault()
  const dragged = dragId
  dragId = null
  reorder(dragged, target.dataset.id)
})

groupsEl.addEventListener("dragend", () => {
  dragId = null
  for (const card of groupsEl.querySelectorAll(".card")) card.classList.remove("drop-target", "dragging")
})

stripEl.addEventListener("click", (event) => {
  const seg = event.target.closest(".seg")
  if (!seg || isBusy()) return
  const link = state.links.find((item) => item.id === seg.dataset.id)
  if (link) openOne(link)
})

document.getElementById("add").addEventListener("click", openAddDialog)
document.getElementById("open-all").addEventListener("click", openAll)
document.getElementById("sign-all").addEventListener("click", signAll)
document.getElementById("auto-schedule").addEventListener("click", openScheduleDialog)
document.getElementById("import").addEventListener("click", openImport)
importDialog.addEventListener("close", () => {
  document.getElementById("import").focus()
})
importDialog.addEventListener("click", (event) => {
  if (event.target === importDialog) document.getElementById("import-cancel").click()
})
importDialog.addEventListener("cancel", (event) => {
  if (importSubmitting()) event.preventDefault()
  else document.getElementById("import-cancel").click()
})
document.querySelector('#add-dialog button[value="cancel"]').addEventListener("click", () => addDialog.close())
addDialog.addEventListener("click", (event) => {
  if (event.target === addDialog) addDialog.close()
})
addForm.addEventListener("submit", submitAdd)
document.getElementById("add-save")?.addEventListener("click", submitAdd)

const discardDialog = document.getElementById("discard-dialog")
if (discardDialog) {
  discardDialog.addEventListener("click", (event) => {
    if (event.target === discardDialog) resolveDiscardEdit(false)
  })
  discardDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    resolveDiscardEdit(false)
  })
}
document.getElementById("discard-keep")?.addEventListener("click", () => resolveDiscardEdit(false))
document.getElementById("discard-confirm")?.addEventListener("click", () => resolveDiscardEdit(true))

const scheduleDialog = document.getElementById("schedule-dialog")
const scheduleForm = document.getElementById("schedule-form")
const scheduleClose = document.getElementById("schedule-close")
const scheduleCancel = document.getElementById("schedule-cancel")
if (scheduleClose) scheduleClose.addEventListener("click", closeScheduleDialog)
if (scheduleCancel) scheduleCancel.addEventListener("click", closeScheduleDialog)
if (scheduleForm) {
  scheduleForm.addEventListener("submit", saveSchedule)
  document.getElementById("schedule-save")?.addEventListener("click", saveSchedule)
  scheduleForm.addEventListener("input", updateSchedulePreview)
  scheduleForm.addEventListener("change", updateSchedulePreview)
  for (const button of scheduleForm.querySelectorAll("[data-time-open]")) {
    button.addEventListener("click", () => toggleTimePicker(button.dataset.timeOpen))
  }
  for (const input of scheduleForm.querySelectorAll(".time-box input[type='time']")) {
    input.addEventListener("click", () => openTimePicker(input.id))
  }
}
const timePicker = document.getElementById("time-picker")
const pickerDone = document.getElementById("picker-done")
if (timePicker) timePicker.addEventListener("click", handlePickerClick)
if (pickerDone) pickerDone.addEventListener("click", closeTimePicker)
if (scheduleDialog) {
  for (const button of scheduleDialog.querySelectorAll("[data-mode]")) {
    button.addEventListener("click", () => setScheduleMode(button.dataset.mode))
  }
  scheduleDialog.addEventListener("click", (event) => {
    if (event.target === scheduleDialog) closeScheduleDialog()
  })
  scheduleDialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !timePicker || timePicker.hidden) return
    event.preventDefault()
    event.stopPropagation()
    closeTimePicker()
  }, true)
  scheduleDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    closeScheduleDialog()
  })
}

const loginDialog = document.getElementById("login-dialog")
const loginClose = document.getElementById("login-close")
const loginCancel = document.getElementById("login-cancel")
const loginConfirm = document.getElementById("login-confirm")
if (loginClose) loginClose.addEventListener("click", cancelLogin)
if (loginCancel) loginCancel.addEventListener("click", cancelLogin)
if (loginConfirm) loginConfirm.addEventListener("click", confirmLogin)
if (loginDialog) {
  loginDialog.addEventListener("click", (event) => {
    if (event.target === loginDialog) cancelLogin()
  })
  loginDialog.addEventListener("cancel", (event) => {
    event.preventDefault()
    cancelLogin()
  })
}

async function startCheckin() {
  try {
    await loadCheckin()
  } catch (error) {
    toast(`读取签到状态失败：${error.message}`, true)
  }
  await probeAll()
}

setInterval(() => {
  if (document.visibilityState !== "visible") return
  if (document.querySelector("dialog[open]")) return
  refreshCheckin().catch(() => {})
}, 20000)

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !document.querySelector("dialog[open]")) {
    refreshCheckin().catch(() => {})
  }
})

let pageBuild = ""

async function readBuild() {
  try {
    const response = await fetch("/api/health", { cache: "no-store" })
    if (!response.ok) return ""
    const data = await response.json()
    if (typeof data?.build !== "string") return ""
    return `${data.build}:${data.boot || ""}`
  } catch {
    return ""
  }
}

async function checkBuild() {
  if (document.visibilityState !== "visible") return
  if (document.querySelector("dialog[open]") || isBusy() || session.editingId) return
  const next = await readBuild()
  if (!next) return
  if (!pageBuild) {
    pageBuild = next
    return
  }
  if (next !== pageBuild) location.reload()
}

readBuild().then((build) => {
  if (build) pageBuild = build
})
setInterval(checkBuild, 5000)
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkBuild()
})

load()
  .then(() => startCheckin())
  .catch((error) => {
  // The service died with an older plugin host: reopen the page that starts
  // a host, then try the service again. MAX_RETRIES matches boot.js.
  const back = params.get("back")
  const retry = Number(params.get("retry")) || 0
  if (back && retry < 6) {
    let next = null
    try {
      next = new URL(back, location.href)
    } catch {
      /* not a URL: show the error */
    }
    if (next) {
      next.searchParams.set("retry", String(retry + 1))
      document.getElementById("subline").textContent = "正在重新连接本地服务…"
      setTimeout(() => location.replace(next.href), 800)
      return
    }
  }
  document.getElementById("subline").textContent = `读取失败：${error.message}`
  toast(`读取失败：${error.message}`, true)
})
