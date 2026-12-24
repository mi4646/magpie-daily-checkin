import test from "node:test"
import assert from "node:assert/strict"
import { editIsDirty } from "../app/lib/edit-draft.js"

const base = {
  name: "Site",
  group: "公益站",
  url: "https://a.test/",
  note: "",
  checkinMode: "auto",
}
const values = (extra = {}) => ({ ...base, ...extra })

test("edit draft is clean when values match the saved link or only differ by trimmed spaces", () => {
  assert.equal(editIsDirty(base, values()), false)
  assert.equal(editIsDirty({ ...base, group: "" }, values({ name: " Site ", group: "  " })), false)
})

test("edit draft detects changes in any field", () => {
  assert.equal(editIsDirty(base, values({ name: "Other" })), true)
  assert.equal(editIsDirty(base, values({ group: "Other" })), true)
  assert.equal(editIsDirty(base, values({ url: "https://b.test/" })), true)
  assert.equal(editIsDirty(base, values({ note: "hi" })), true)
  assert.equal(editIsDirty(base, values({ checkinMode: "off" })), true)
})
