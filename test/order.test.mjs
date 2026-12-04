import test from "node:test"
import assert from "node:assert/strict"
import { sortLinks, canReorder } from "../app/lib/store.js"

const link = (id, group, enabled = true) => ({ id, group, enabled })

test("enabled links sort before disabled ones within a group", () => {
  const input = [link("a1", "A"), link("a2", "A", false), link("a3", "A")]
  assert.deepEqual(sortLinks(input).map((l) => l.id), ["a1", "a3", "a2"])
})

test("relative order inside each section is preserved", () => {
  const input = [
    link("a1", "A"),
    link("a2", "A"),
    link("a3", "A", false),
    link("a4", "A", false),
  ]
  assert.deepEqual(sortLinks(input).map((l) => l.id), ["a1", "a2", "a3", "a4"])
})

test("group interleaving in the flat array is preserved", () => {
  const input = [
    link("a1", "A"),
    link("b1", "B"),
    link("a2", "A", false),
    link("b2", "B", false),
    link("a3", "A"),
  ]
  assert.deepEqual(sortLinks(input).map((l) => l.id), ["a1", "b1", "a3", "b2", "a2"])
})

test("is idempotent, handles empty input, and does not mutate the input", () => {
  assert.deepEqual(sortLinks([]), [])
  const sorted = [link("a1", "A"), link("a2", "A", false)]
  assert.deepEqual(sortLinks(sorted).map((l) => l.id), ["a1", "a2"])
  const input = [link("a1", "A", false), link("a2", "A")]
  const copy = input.slice()
  sortLinks(input)
  assert.deepEqual(input, copy)
})

test("moves are rejected across the enabled/disabled boundary", () => {
  const enabled = link("a1", "A")
  const disabled = link("a2", "A", false)
  assert.equal(canReorder(enabled, disabled), false)
  assert.equal(canReorder(enabled, link("b1", "B")), false)
  assert.equal(canReorder(enabled, undefined), false)
  assert.equal(canReorder(enabled, link("a3", "A")), true)
})
