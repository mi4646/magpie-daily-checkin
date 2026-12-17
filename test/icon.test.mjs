import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

test("manifest and page icons match the app icon", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"))
  const icon = await readFile(new URL("../app/icon.svg", import.meta.url))
  const pageIcon = await readFile(new URL("../page/icon.svg", import.meta.url))
  assert.equal(pkg.magpie.icon, `data:image/svg+xml;base64,${icon.toString("base64")}`)
  assert.equal(pageIcon.toString(), icon.toString())
})
