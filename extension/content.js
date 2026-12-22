;(() => {
  const shadowRootOf = (el) => {
    try {
      if (el.shadowRoot) return el.shadowRoot
      if (chrome.dom && chrome.dom.openOrClosedShadowRoot) return chrome.dom.openOrClosedShadowRoot(el)
    } catch {
      /* not a shadow host */
    }
    return null
  }
  if (location.hostname === "challenges.cloudflare.com") {
    const deadline = Date.now() + 120000
    const reportRect = () => {
      if (!document.body) return false
      const checkbox = shadowRootOf(document.body)?.querySelector('input[type="checkbox"]')
      if (!checkbox) return false
      if (checkbox.checked) return true
      const rect = checkbox.getBoundingClientRect()
      if (!(rect.width > 0 && rect.height > 0)) return false
      try {
        chrome.runtime
          .sendMessage({
            type: "dk-turnstile-rect",
            rect: [rect.x, rect.y, rect.width, rect.height],
          })
          .catch(() => {})
      } catch {
        /* extension context gone */
      }
      return false
    }
    const timer = setInterval(() => {
      if (reportRect() || Date.now() > deadline) clearInterval(timer)
    }, 600)
    setTimeout(() => {
      if (reportRect()) clearInterval(timer)
    }, 300)
    return
  }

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
  const securityCheckPattern =
    /请完成安全验证以继续|請完成安全驗證以繼續|Please complete the security check to continue\./
  const findTurnstileFrame = () => {
    const rectOf = (frame) => {
      if (!String(frame.src).includes("challenges.cloudflare.com")) return null
      const rect = frame.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0 ? [rect.x, rect.y, rect.width, rect.height] : null
    }
    for (const frame of document.querySelectorAll("iframe")) {
      const rect = rectOf(frame)
      if (rect) return rect
    }
    for (const el of document.querySelectorAll("*")) {
      const root = shadowRootOf(el)
      if (!root) continue
      for (const frame of root.querySelectorAll("iframe")) {
        const rect = rectOf(frame)
        if (rect) return rect
      }
    }
    return null
  }
  const reportTurnstileWidget = () => {
    const token = document.querySelector('input[name="cf-turnstile-response"]')?.value
    if (token) return true
    const rect = findTurnstileFrame()
    if (rect) {
      try {
        chrome.runtime.sendMessage({ type: "dk-turnstile-widget", callback, rect }).catch(() => {})
      } catch {
        /* extension context gone */
      }
    }
    return false
  }
  const watchSecurityCheck = () => {
    const verifyDeadline = Date.now() + 30000
    let reported = false
    let widgetTicks = 0
    let widgetTimer = null
    const check = () => {
      if (reported) return
      const shown =
        securityCheckPattern.test(document.body?.innerText || "") ||
        Boolean(document.querySelector('input[name="cf-turnstile-response"]'))
      if (shown) {
        reported = true
        report("verify")
        if (reportTurnstileWidget()) return
        widgetTimer = setInterval(() => {
          if (reportTurnstileWidget() || ++widgetTicks >= 200) clearInterval(widgetTimer)
        }, 600)
        return
      }
      if (Date.now() < verifyDeadline) setTimeout(check, 500)
    }
    setTimeout(check, 500)
  }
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
      watchSecurityCheck()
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
