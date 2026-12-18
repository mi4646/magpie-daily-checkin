const CALLBACK_RE = /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{32}$/
const EVENTS = new Set(["ready", "clicked", "already", "not-found", "session-failed"])

function tabOrigin(sender) {
  try {
    const url = new URL(sender?.tab?.url || "")
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : ""
  } catch {
    return ""
  }
}

function domainMatches(domain, host) {
  const cleanDomain = String(domain || "").replace(/^\./, "").toLowerCase()
  const cleanHost = String(host || "").toLowerCase()
  return Boolean(cleanDomain && cleanHost && (cleanDomain === cleanHost || cleanHost.endsWith(`.${cleanDomain}`)))
}

async function collectCookies(origin) {
  try {
    const host = new URL(origin).hostname.toLowerCase()
    const all = await chrome.cookies.getAll({})
    return all
      .filter((cookie) => domainMatches(cookie.domain, host))
      .map((cookie) => ({
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path || "/",
      }))
  } catch {
    return []
  }
}

async function injectCookies(callback, origin) {
  const response = await fetch(`${callback}/session`, {
    method: "GET",
    headers: { "x-dk-extension": "1" },
    cache: "no-store",
  })
  if (!response.ok) return false
  const data = await response.json().catch(() => null)
  const cookies = Array.isArray(data?.cookies) ? [...data.cookies] : []
  if (
    cookies.some((cookie) => cookie?.name === "new_api_refresh") &&
    !cookies.some((cookie) => cookie?.name === "new_api_has_session")
  ) {
    cookies.push({ name: "new_api_has_session", value: "1", path: "/" })
  }
  const expirationDate = Math.floor(Date.now() / 1000) + 7 * 24 * 3600
  for (const cookie of cookies) {
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string") continue
    const path = typeof cookie.path === "string" && cookie.path.startsWith("/") ? cookie.path : "/"
    try {
      await chrome.cookies.set({
        url: origin + path,
        name: cookie.name,
        value: cookie.value,
        path,
        secure: origin.startsWith("https://"),
        httpOnly: cookie.name !== "new_api_has_session",
        sameSite: "lax",
        expirationDate,
      })
    } catch {
      /* ignore invalid cookies */
    }
  }
  return true
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return
  const callback = typeof message.callback === "string" ? message.callback : ""
  if (!CALLBACK_RE.test(callback)) {
    if (message.type === "dk-start") sendResponse({ ok: false })
    return
  }
  if (message.type === "dk-start") {
    const origin = tabOrigin(sender)
    if (!origin) {
      sendResponse({ ok: false })
      return
    }
    injectCookies(callback, origin)
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }))
    return true
  }
  if (message.type === "dk-report") {
    const event = String(message.event || "")
    if (!EVENTS.has(event)) return
    const origin = tabOrigin(sender)
    const needsCookies = event === "clicked" || event === "already"
    ;(needsCookies ? collectCookies(origin) : Promise.resolve(null))
      .then((cookies) => {
        const payload = { origin }
        if (cookies) payload.cookies = cookies
        return fetch(`${callback}/${event}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body: JSON.stringify(payload),
          cache: "no-store",
        })
      })
      .catch(() => {})
  }
})
