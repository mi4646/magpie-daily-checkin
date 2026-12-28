import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

test("plugin page saves via type=button (Magpie sandbox blocks form submits)", async () => {
  const html = await readFile(new URL("../app/index.html", import.meta.url), "utf8")
  const app = await readFile(new URL("../app/app.js", import.meta.url), "utf8")
  assert.equal(/type="submit"/.test(html), false)
  assert.match(html, /<button type="button"[^>]*id="schedule-save"/)
  assert.match(html, /<button[^>]*type="button"[^>]*id="add-save"/)
  assert.match(app, /getElementById\("schedule-save"\)\?\.addEventListener\("click", saveSchedule\)/)
  assert.match(app, /getElementById\("add-save"\)\?\.addEventListener\("click", submitAdd\)/)
})

test("plugin page applies the theme Magpie pushes after boot navigates to the service", async () => {
  const app = await readFile(new URL("../app/app.js", import.meta.url), "utf8")
  assert.match(app, /addEventListener\("message", \(event\) => \{/)
  assert.match(app, /event\.source !== parent/)
  assert.match(app, /message\.magpie !== 1 \|\| message\.event !== "theme"/)
  assert.match(app, /applyHostTheme\(message\.data\)/)
})
