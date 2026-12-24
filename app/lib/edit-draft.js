// Draft comparison for the inline link editor. Pure helper so the dirty
// check can be tested without a DOM.
import { DEFAULT_GROUP } from "./store.js"

const trim = (value) => String(value ?? "").trim()

export function editIsDirty(link, values) {
  return (
    trim(values.name) !== trim(link.name) ||
    (trim(values.group) || DEFAULT_GROUP) !== (trim(link.group) || DEFAULT_GROUP) ||
    trim(values.url) !== trim(link.url) ||
    trim(values.note) !== trim(link.note) ||
    (values.checkinMode || link.checkinMode || "auto") !== (link.checkinMode || "auto")
  )
}
