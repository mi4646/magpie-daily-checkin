import { readFileSync, writeFileSync } from "node:fs"

const bump = String(process.argv[2] || "patch").toLowerCase()
const pkg = JSON.parse(readFileSync("package.json", "utf8"))
const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(pkg.version || ""))
if (!match) {
  console.error(`无法解析版本号：${pkg.version}`)
  process.exit(1)
}
let [major, minor, patch] = match.slice(1).map(Number)
if (bump === "major") {
  major += 1
  minor = 0
  patch = 0
} else if (bump === "minor") {
  minor += 1
  patch = 0
} else if (bump === "patch") {
  patch += 1
} else {
  console.error(`未知的递增类型：${bump}（可用：patch / minor / major）`)
  process.exit(1)
}
pkg.version = `${major}.${minor}.${patch}`
writeFileSync("package.json", `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`版本号已更新为 ${pkg.version}`)
