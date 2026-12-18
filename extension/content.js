;(() => {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""))
  if (params.get("dk-auto") !== "1") return
  const callback = params.get("dk-cb") || ""
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/.test(callback)) return

  const origin = location.origin
  const report = (event) => {
    try {
      chrome.runtime.sendMessage({ type: "dk-report", callback, event }).catch(() => {})
    } catch {
      /* extension context gone */
    }
  }

  if (params.get("dk-injected") !== "1") {
    try {
      chrome.runtime
        .sendMessage({ type: "dk-start", callback })
        .then((response) => {
          if (!response?.ok) {
            report("session-failed")
            return
          }
          const next = new URLSearchParams(params)
          next.set("dk-injected", "1")
          location.replace(`${origin}/profile#${next.toString()}`)
        })
        .catch(() => report("session-failed"))
    } catch {
      report("session-failed")
    }
    return
  }

  report("ready")
  const clickLabels = new Set(["立即签到", "Check in now"])
  const doneLabels = new Set(["已签到", "Checked in"])
  const signInPath = /\/(sign-in|login|signin)\b/i
  const deadline = Date.now() + 30000
  let finished = false
  // The page rotates the refresh token as soon as its app boots, which
  // invalidates the copy the plugin injected. Report the jar periodically so
  // the rotated cookie reaches the plugin even when no button is found.
  let cookieTicks = 0
  const cookieTimer = setInterval(() => {
    report("cookies")
    if (++cookieTicks >= 10) clearInterval(cookieTimer)
  }, 3000)
  const normalize = (text) => String(text || "").replace(/\s+/g, " ").trim()
  const findButton = () => {
    for (const button of document.querySelectorAll("button")) {
      const label = normalize(button.textContent)
      if (!clickLabels.has(label) && !doneLabels.has(label)) continue
      return { button, label }
    }
    return null
  }
  const tick = () => {
    if (finished) return
    const found = findButton()
    if (found) {
      finished = true
      clearInterval(cookieTimer)
      if (doneLabels.has(found.label) || found.button.disabled) {
        report("already")
        return
      }
      try {
        found.button.scrollIntoView({ block: "center" })
      } catch {
        /* ignore */
      }
      found.button.click()
      report("clicked")
      return
    }
    if (signInPath.test(location.pathname)) {
      finished = true
      clearInterval(cookieTimer)
      report("session-failed")
      return
    }
    if (Date.now() > deadline) {
      finished = true
      clearInterval(cookieTimer)
      report("not-found")
      return
    }
    setTimeout(tick, 350)
  }
  tick()
})()
