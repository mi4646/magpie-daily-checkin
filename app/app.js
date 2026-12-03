// Entry point: theme, event wiring, initial load.
import { state } from "./lib/store.js"
import { render, toast } from "./lib/view.js"
import {
  load,
  onRender,
  openAll,
  openOne,
  move,
  requestDelete,
  getPendingDelete,
  openDialog,
  submitForm,
  toggleEnabled,
  openImport,
  importSelected,
} from "./lib/actions.js"

const theme = new URLSearchParams(location.search).get("theme")
document.documentElement.dataset.theme =
  theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches)
    ? "dark"
    : "light"

onRender(render)

const listEl = document.getElementById("list")
const dialog = document.getElementById("dialog")
const importDialog = document.getElementById("import-dialog")
const form = document.getElementById("form")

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
  await toggleEnabled(link, control.checked)
})

document.getElementById("add").addEventListener("click", () => openDialog(null))
document.getElementById("open-all").addEventListener("click", openAll)
document.getElementById("import").addEventListener("click", openImport)
document.getElementById("import-cancel").addEventListener("click", () => importDialog.close())
document.getElementById("import-add").addEventListener("click", importSelected)
importDialog.addEventListener("click", (event) => {
  if (event.target === importDialog) importDialog.close()
})

document.querySelector('#dialog button[value="cancel"]').addEventListener("click", () => dialog.close())
dialog.addEventListener("click", (event) => {
  if (event.target === dialog) dialog.close()
})

form.addEventListener("submit", submitForm)

const summaryEl = document.getElementById("summary")
load().catch((error) => {
  summaryEl.textContent = `读取失败：${error.message}`
  toast(`读取失败：${error.message}`, true)
})
