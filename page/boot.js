// The plugin page is sandboxed: it cannot fetch, so it can only navigate
// itself. Go straight to this plugin's local service, carrying the window's
// theme and language.
(async () => {
  const status = document.getElementById("status")
  const params = new URLSearchParams(location.search)
  const retry = Number(params.get("retry")) || 0
  const MAX_RETRIES = 6
  try {
    if (retry > MAX_RETRIES) {
      status.textContent = "本地服务还没有就绪。请关闭这个页面再打开一次。"
      return
    }
    let theme = null
    try {
      theme = await window.magpie?.ready
    } catch {
      /* an older Magpie may not have ready */
    }
    let port = 3497
    try {
      const options = await window.magpie?.options?.get?.()
      if (Number(options?.port) > 0) port = Number(options.port)
    } catch {
      /* fall back to the manifest default */
    }
    let service = ""
    try {
      const value = window.magpie?.service
      if (typeof value === "string" && /^https?:\/\//.test(value)) service = value
    } catch {
      /* older Magpie: use the loopback port */
    }
    if (!service) {
      const host = String(location.hostname || "")
        .toLowerCase()
        .replace(/^\[|\]$/g, "")
      const local =
        !host ||
        host === "localhost" ||
        host.endsWith(".localhost") ||
        host === "::1" ||
        /^127\./.test(host)
      if (!local) {
        status.textContent = "请升级 Magpie 以支持本地插件服务，或在本机浏览器打开签到页。"
        return
      }
      service = `http://127.0.0.1:${port}/`
    }
    const url = new URL(service, location.href)
    url.searchParams.set("uiOrigin", url.origin)
    // The service page comes back here when it cannot reach its own service
    // (it died with an older host): this page asks Magpie to bring the host
    // up again, then tries the service once more.
    url.searchParams.set("back", location.href)
    url.searchParams.set("retry", String(retry))
    if (theme?.dark) url.searchParams.set("theme", "dark")
    if (theme?.lang) url.searchParams.set("lang", String(theme.lang))
    if (theme?.tokens) url.searchParams.set("tokens", JSON.stringify(theme.tokens))
    // A host taking over from a retired one may need a retry or two: give it
    // a moment before the frame leaves Magpie's page.
    await new Promise((resolve) => setTimeout(resolve, retry > 0 ? 1000 : 250))
    location.replace(url.href)
  } catch (error) {
    status.textContent = `连接失败：${String(error?.message || error)}`
  }
})()
