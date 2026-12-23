import test from "node:test"
import assert from "node:assert/strict"
import {
  findTodayReward,
  formatNewApiReward,
  newApiAdapter,
  sub2apiAdapter,
} from "../lib/adapters.mjs"

const origin = "https://site.test"
const fixedNow = Date.parse("2026-12-17T00:30:00Z")
const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })

const meta = {
  quotaDisplayType: "USD",
  quotaPerUnit: 500000,
  usdExchangeRate: 7.3,
  customCurrencySymbol: "¤",
  customCurrencyExchangeRate: 1,
}

test("probe detects New API support, disabled check-in, unreachable and unsupported", async () => {
  const supported = await newApiAdapter.probe(origin, {
    fetch: async () =>
      jsonResponse({
        success: true,
        data: {
          checkin_enabled: true,
          turnstile_check: true,
          quota_display_type: "USD",
          quota_per_unit: 500000,
          system_name: "Test",
        },
      }),
  })
  assert.equal(supported.status, "supported")
  assert.equal(supported.turnstile, true)
  assert.equal(supported.meta.quotaPerUnit, 500000)

  const disabled = await newApiAdapter.probe(origin, {
    fetch: async () =>
      jsonResponse({ success: true, data: { checkin_enabled: false, turnstile_check: false } }),
  })
  assert.equal(disabled.status, "disabled-feature")

  const down = await newApiAdapter.probe(origin, {
    fetch: async () => new Response("error code: 1033", { status: 530 }),
  })
  assert.equal(down.status, "unreachable")
  assert.equal(down.message, "HTTP 530")

  const missing = await newApiAdapter.probe(origin, {
    fetch: async () => new Response("not found", { status: 404 }),
  })
  assert.equal(missing.status, "unsupported")

  const other = await newApiAdapter.probe(origin, {
    fetch: async () => jsonResponse({ success: true, data: { title: "Other" } }),
  })
  assert.equal(other.status, "unsupported")

  const network = await newApiAdapter.probe(origin, {
    fetch: async () => {
      throw new TypeError("fetch failed")
    },
  })
  assert.equal(network.status, "unreachable")
  assert.equal(network.message, "网络错误")
})

test("verify refreshes a modern New API browser session and persists the rotated cookie", async () => {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return jsonResponse(
      {
        success: true,
        data: {
          access_token: "access-1",
          token_type: "Bearer",
          access_expires_at: 1800000000,
          session: { sid: "sid-1" },
        },
      },
      200,
      { "set-cookie": "new_api_refresh=rotated-1; Path=/api/user/auth; HttpOnly; Secure; SameSite=Strict" },
    )
  }
  const verified = await newApiAdapter.verify(
    origin,
    {
      cookies: [
        { name: "new_api_refresh", value: "old-1", domain: "site.test", path: "/api/user/auth" },
      ],
      localStorage: {},
    },
    { fetch, now: () => fixedNow },
  )
  assert.equal(verified.ok, true)
  assert.equal(verified.credential.mode, "session")
  assert.equal(verified.credential.accessToken, "access-1")
  assert.equal(
    verified.credential.cookies.find((cookie) => cookie.name === "new_api_refresh").value,
    "rotated-1",
  )
  assert.equal(calls.length, 1)
  assert.match(calls[0].url, /\/api\/user\/auth\/refresh$/)
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.headers.Origin, origin)
  assert.match(calls[0].init.headers.Cookie, /new_api_refresh=old-1/)
})

test("verify rejects an expired refresh session and falls back to legacy localStorage tokens", async () => {
  const expired = await newApiAdapter.verify(
    origin,
    {
      cookies: [{ name: "new_api_refresh", value: "old", domain: "site.test", path: "/api/user/auth" }],
      localStorage: {},
    },
    {
      fetch: async () =>
        jsonResponse({ success: false, code: "AUTH_SESSION_REQUIRED", message: "expired" }, 401),
      now: () => fixedNow,
    },
  )
  assert.equal(expired.ok, false)

  const legacy = await newApiAdapter.verify(
    origin,
    { cookies: [], localStorage: { auth_token: "legacy-token-123456" } },
    {
      fetch: async (url, init) => {
        assert.match(url, /\/api\/user\/self$/)
        assert.equal(init.headers.Authorization, "Bearer legacy-token-123456")
        return jsonResponse({ success: true, data: { id: 1 } })
      },
      now: () => fixedNow,
    },
  )
  assert.equal(legacy.ok, true)
  assert.equal(legacy.credential.mode, "legacy")
  assert.equal(legacy.credential.accessToken, "legacy-token-123456")
})

test("verify reads legacy user JSON from localStorage and keeps the user id header", async () => {
  const legacy = await newApiAdapter.verify(
    origin,
    {
      cookies: [],
      localStorage: {
        user: JSON.stringify({ id: 42, username: "tester", token: "legacy-user-json-token" }),
      },
    },
    {
      fetch: async (url, init) => {
        assert.match(url, /\/api\/user\/self$/)
        assert.equal(init.headers.Authorization, "Bearer legacy-user-json-token")
        assert.equal(init.headers["New-Api-User"], "42")
        return jsonResponse({ success: true, data: { id: 42 } })
      },
      now: () => fixedNow,
    },
  )
  assert.equal(legacy.ok, true)
  assert.equal(legacy.credential.mode, "legacy")
  assert.equal(legacy.credential.accessToken, "legacy-user-json-token")
  assert.equal(legacy.credential.userId, "42")
})

test("cookie session sites verify and check in with the user id header", async () => {
  const calls = []
  let checkedIn = false
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
    if (url.endsWith("/api/user/self")) return jsonResponse({ success: true, data: { id: 42 } })
    if (url.endsWith("/api/user/checkin") && (init.method || "GET") === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: checkedIn, records: [] } },
      })
    }
    if (url.endsWith("/api/user/checkin") && init.method === "POST") {
      checkedIn = true
      return jsonResponse({ success: true, data: { quota_awarded: 250000 } })
    }
    throw new Error(`unexpected ${init.method || "GET"} ${url}`)
  }
  const verified = await newApiAdapter.verify(
    origin,
    {
      cookies: [{ name: "session", value: "cookie-session", domain: "site.test", path: "/" }],
      localStorage: { user: JSON.stringify({ id: 42, username: "tester" }) },
    },
    { fetch, now: () => fixedNow },
  )
  assert.equal(verified.ok, true)
  assert.equal(verified.credential.mode, "cookie")
  assert.equal(verified.credential.userId, "42")
  assert.equal(verified.credential.accessToken, "")

  const result = await newApiAdapter.checkin(origin, verified.credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta },
  })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$0.50")
  assert.equal(calls.length, 3)
  for (const call of calls) {
    assert.equal(call.headers["New-Api-User"], "42")
    assert.match(call.headers.Cookie, /session=cookie-session/)
    assert.equal(call.headers.Authorization, undefined)
  }
})

test("request solves an Alibaba ESA challenge and reuses the cookie jar", async () => {
  const originChallenge = "https://esa-challenge.test"
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, headers: init.headers || {} })
    if (calls.length === 1) {
      return new Response(
        "<html><script>var arg1='abc';document.cookie='waf_token=solved; path=/';</script></html>",
        {
          status: 200,
          headers: {
            "content-type": "text/html",
            "set-cookie": "acw_tc=gateway-cookie; Path=/; HttpOnly",
          },
        },
      )
    }
    return jsonResponse({
      success: true,
      data: { checkin_enabled: true, turnstile_check: false, system_name: "Any Router" },
    })
  }
  const probe = await newApiAdapter.probe(originChallenge, { fetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.turnstile, false)
  assert.equal(calls.length, 2)
  assert.match(calls[1].headers.Cookie, /waf_token=solved/)
  assert.match(calls[1].headers.Cookie, /acw_tc=gateway-cookie/)
  assert.match(calls[1].headers["User-Agent"], /Chrome/)

  const reuseCalls = []
  const reuseFetch = async (url, init = {}) => {
    reuseCalls.push({ url, headers: init.headers || {} })
    return jsonResponse({
      success: true,
      data: { checkin_enabled: true, turnstile_check: false },
    })
  }
  const secondProbe = await newApiAdapter.probe(originChallenge, { fetch: reuseFetch })
  assert.equal(secondProbe.status, "supported")
  assert.match(reuseCalls[0].headers.Cookie, /waf_token=solved/)
  assert.match(reuseCalls[0].headers.Cookie, /acw_tc=gateway-cookie/)
})

test("sub2api adapter probes, verifies localStorage tokens, and claims check-in", async () => {
  const probeCalls = []
  const probeFetch = async (url) => {
    probeCalls.push(url)
    if (url.endsWith("/api/v1/settings/public")) {
      return jsonResponse({
        code: 0,
        data: {
          site_name: "Hiyo Free",
          turnstile_enabled: false,
          version: "0.1.166-free",
          registration_enabled: true,
        },
      })
    }
    if (url.endsWith("/api/v1/checkin")) return jsonResponse({ code: "UNAUTHORIZED", message: "auth required" }, 401)
    throw new Error(`unexpected ${url}`)
  }
  const probe = await sub2apiAdapter.probe(origin, { fetch: probeFetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.adapter, "sub2api")
  assert.equal(probe.turnstile, false)
  assert.equal(probeCalls.length, 2)

  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body })
    if (url.endsWith("/api/v1/user/profile")) {
      return jsonResponse({ code: 0, data: { id: 42, username: "tester" } })
    }
    if (url.endsWith("/api/v1/checkin") && (init.method || "GET") === "GET") {
      return jsonResponse({
        code: 0,
        data: {
          enabled: true,
          can_claim: true,
          daily_available: true,
          daily_claimed: false,
          amount_min: 0.5,
          amount_max: 2,
        },
      })
    }
    if (url.endsWith("/api/v1/checkin") && init.method === "POST") {
      return jsonResponse({ code: 0, message: "success", data: { amount: 1.25, balance: 11.25 } })
    }
    throw new Error(`unexpected ${url}`)
  }
  const verified = await sub2apiAdapter.verify(
    origin,
    {
      cookies: [],
      localStorage: {
        auth_token: "sub2-access",
        refresh_token: "sub2-refresh",
        token_expires_at: String(fixedNow + 3_600_000),
        auth_user: JSON.stringify({ id: 42, username: "tester" }),
      },
    },
    { fetch, now: () => fixedNow },
  )
  assert.equal(verified.ok, true)
  assert.equal(verified.credential.mode, "sub2api")
  assert.equal(verified.credential.accessToken, "sub2-access")
  assert.equal(verified.credential.refreshToken, "sub2-refresh")
  assert.equal(verified.credential.userId, "42")

  const pending = await sub2apiAdapter.checkinStatus(origin, verified.credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta },
  })
  assert.equal(pending.result.state, "pending")

  const result = await sub2apiAdapter.checkin(origin, verified.credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta },
  })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$1.25")
  assert.equal(calls.some((call) => call.headers.Authorization === "Bearer sub2-access"), true)
  assert.equal(calls.some((call) => call.method === "POST" && call.body === "{}"), true)
})

test("sub2api adapter never claims twice on the same day", async () => {
  let posts = 0
  const fetch = async (url, init = {}) => {
    if (url.endsWith("/api/v1/checkin")) {
      if (init.method === "POST") posts += 1
      return jsonResponse({
        code: 0,
        data: {
          enabled: true,
          can_claim: true,
          daily_available: true,
          daily_claimed: true,
          bonus_available: 2,
        },
      })
    }
    throw new Error(`unexpected ${url}`)
  }
  const result = await sub2apiAdapter.checkin(
    origin,
    {
      mode: "sub2api",
      accessToken: "tok",
      accessExpiresAt: fixedNow + 3_600_000,
      cookies: [],
      localStorage: {},
    },
    { fetch, now: () => fixedNow, probe: { meta } },
  )
  assert.equal(result.result.state, "done")
  assert.equal(posts, 0)
})

test("sub2api adapter supports the redeem check-in API variant", async () => {
  const probeCalls = []
  const probeFetch = async (url) => {
    probeCalls.push(url)
    if (url.endsWith("/api/v1/settings/public")) {
      return jsonResponse({
        code: 0,
        data: { site_name: "大肥鱼", turnstile_enabled: false, version: "0.2.19", registration_enabled: true },
      })
    }
    if (url.endsWith("/api/v1/checkin")) return new Response("404 page not found", { status: 404 })
    if (url.endsWith("/api/v1/redeem/checkin")) {
      return jsonResponse({ code: "UNAUTHORIZED", message: "Authorization header is required" }, 401)
    }
    throw new Error(`unexpected ${url}`)
  }
  const probe = await sub2apiAdapter.probe(origin, { fetch: probeFetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.adapter, "sub2api")
  assert.equal(probe.meta.checkinStyle, "redeem")
  assert.equal(probeCalls.some((url) => url.endsWith("/api/v1/redeem/checkin")), true)

  let posts = 0
  const fetch = async (url, init = {}) => {
    if (url.endsWith("/api/v1/redeem/checkin") && (init.method || "GET") === "GET") {
      return jsonResponse({ code: 0, data: { checked_in_today: false } })
    }
    if (url.endsWith("/api/v1/redeem/checkin") && init.method === "POST") {
      posts += 1
      assert.equal(init.body, undefined)
      return jsonResponse({
        code: 0,
        data: { reward_amount: 2.5, new_balance: 12.5, checked_in_at: "2026-12-18T08:00:00Z" },
      })
    }
    throw new Error(`unexpected ${url} ${init.method || "GET"}`)
  }
  const credential = {
    mode: "sub2api",
    accessToken: "casa-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const result = await sub2apiAdapter.checkin(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta: { checkinStyle: "redeem" } },
  })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$2.50")
  assert.equal(posts, 1)

  const done = await sub2apiAdapter.checkin(origin, credential, {
    fetch: async (url, init = {}) => {
      assert.equal(init.method || "GET", "GET")
      return jsonResponse({ code: 0, data: { checked_in_today: true, reward_amount: 2.5 } })
    },
    now: () => fixedNow,
    probe: { meta: { checkinStyle: "redeem" } },
  })
  assert.equal(done.result.state, "done")
})

test("sub2api adapter refreshes an expired access token before check-in", async () => {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, init })
    if (url.endsWith("/api/v1/auth/refresh")) {
      assert.equal(init.method, "POST")
      assert.equal(init.body, JSON.stringify({ refresh_token: "sub2-refresh" }))
      return jsonResponse({
        code: 0,
        data: { access_token: "sub2-access-2", refresh_token: "sub2-refresh-2", expires_in: 3600 },
      })
    }
    if (url.endsWith("/api/v1/checkin") && (init.method || "GET") === "GET") {
      return jsonResponse({
        code: 0,
        data: { enabled: true, can_claim: false, daily_available: false, daily_claimed: true },
      })
    }
    throw new Error(`unexpected ${url} ${init.method || "GET"}`)
  }
  const credential = {
    mode: "sub2api",
    accessToken: "expired",
    refreshToken: "sub2-refresh",
    accessExpiresAt: fixedNow - 1,
    cookies: [],
    localStorage: {},
  }
  const result = await sub2apiAdapter.checkin(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta },
  })
  assert.equal(result.result.state, "done")
  assert.equal(result.credential.accessToken, "sub2-access-2")
  assert.equal(result.credential.refreshToken, "sub2-refresh-2")
  assert.equal(result.credential.accessExpiresAt, fixedNow + 3_600_000)
  const getCall = calls.find((call) => call.url.endsWith("/api/v1/checkin"))
  assert.equal(getCall.init.headers.Authorization, "Bearer sub2-access-2")
})

test("checkin claims reward and formats it with the site currency settings", async () => {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body })
    if ((init.method || "GET") === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    return jsonResponse({ success: true, data: { quota_awarded: 250000, checkin_date: "2026-12-17" } })
  }
  const result = await newApiAdapter.checkin(
    origin,
    { mode: "session", accessToken: "tok", accessExpiresAt: fixedNow + 3_600_000, cookies: [] },
    {
      fetch,
      now: () => fixedNow,
      probe: { meta, turnstile: false },
    },
  )
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$0.50")
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, `${origin}/api/user/checkin`)
  assert.equal(calls[0].headers.Authorization, "Bearer tok")
  assert.equal(calls[1].method, "POST")
  assert.equal(calls[1].body, "{}")
})

test("checkin maps already-checked status from GET without posting", async () => {
  let posts = 0
  const fetch = async (url, init = {}) => {
    if ((init.method || "GET") === "POST") posts += 1
    return jsonResponse({
      success: true,
      data: {
        enabled: true,
        stats: {
          checked_in_today: true,
          records: [{ checkin_date: "2026-12-17", quota_awarded: 500000 }],
        },
      },
    })
  }
  const result = await newApiAdapter.checkin(
    origin,
    { mode: "session", accessToken: "tok", accessExpiresAt: fixedNow + 3_600_000, cookies: [] },
    { fetch, now: () => fixedNow, probe: { meta } },
  )
  assert.equal(result.result.state, "done")
  assert.equal(result.result.reward, "$1.00")
  assert.equal(posts, 0)
})

test("checkin refreshes an expired access token before calling the check-in API", async () => {
  const calls = []
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
    if (url.endsWith("/api/user/auth/refresh")) {
      return jsonResponse(
        { success: true, data: { access_token: "access-2", access_expires_at: 1800000000 } },
        200,
        { "set-cookie": "new_api_refresh=new-cookie; Path=/api/user/auth; HttpOnly; Secure" },
      )
    }
    if ((init.method || "GET") === "GET") {
      return jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, records: [] } },
      })
    }
    assert.equal(init.headers.Authorization, "Bearer access-2")
    return jsonResponse({ success: true, data: { quota_awarded: 250000 } })
  }
  const credential = {
    mode: "session",
    accessToken: "stale-token",
    accessExpiresAt: fixedNow - 10_000,
    cookies: [{ name: "new_api_refresh", value: "old-cookie", domain: "site.test", path: "/api/user/auth" }],
  }
  const result = await newApiAdapter.checkin(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe: { meta },
  })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.credential.accessToken, "access-2")
  assert.equal(
    result.credential.cookies.find((cookie) => cookie.name === "new_api_refresh").value,
    "new-cookie",
  )
  assert.equal(calls[0].url.endsWith("/api/user/auth/refresh"), true)
})

test("checkin reports an expired login when the refresh token is rejected", async () => {
  let checkinCalls = 0
  const fetch = async (url, init = {}) => {
    if (url.endsWith("/api/user/auth/refresh")) {
      return jsonResponse({ success: false, message: "invalid" }, 401)
    }
    checkinCalls += 1
    return jsonResponse({ success: true })
  }
  const result = await newApiAdapter.checkin(
    origin,
    {
      mode: "session",
      accessToken: "",
      accessExpiresAt: 0,
      cookies: [{ name: "new_api_refresh", value: "old", domain: "site.test", path: "/api/user/auth" }],
    },
    { fetch, now: () => fixedNow, probe: { meta } },
  )
  assert.equal(result.result.state, "need_login")
  assert.equal(result.result.expired, true)
  assert.equal(checkinCalls, 0)
})

test("checkin maps Turnstile failures, already-checked POST errors, 429 and authorization failures", async () => {
  const baseCredential = {
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
  }
  const checkinWith = (postResponse) =>
    newApiAdapter.checkin(origin, structuredClone(baseCredential), {
      now: () => fixedNow,
      probe: { meta, turnstile: true },
      fetch: async (url, init = {}) => {
        if ((init.method || "GET") === "GET") {
          return jsonResponse({
            success: true,
            data: { enabled: true, stats: { checked_in_today: false, records: [] } },
          })
        }
        return postResponse()
      },
    })

  const turnstile = await checkinWith(() =>
    jsonResponse({ success: false, message: "Turnstile token is empty" }),
  )
  assert.equal(turnstile.result.state, "manual")

  const already = await checkinWith(() =>
    jsonResponse({ success: false, message: "Already checked in today" }),
  )
  assert.equal(already.result.state, "done")

  const limited = await checkinWith(() => new Response("slow down", { status: 429 }))
  assert.equal(limited.result.state, "failed")
  assert.equal(limited.result.transient, true)

  const unauthorized = await newApiAdapter.checkin(origin, structuredClone(baseCredential), {
    now: () => fixedNow,
    probe: { meta },
    fetch: async () =>
      jsonResponse(
        { success: false, code: "AUTH_UNAUTHORIZED", message: "Unauthorized, invalid access token" },
        401,
      ),
  })
  assert.equal(unauthorized.result.state, "need_login")
  assert.equal(unauthorized.result.expired, true)
})

test("checkinStatus reads the daily status without posting", async () => {
  let posts = 0
  const credential = {
    mode: "session",
    accessToken: "tok",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
  }
  const statusWith = (stats) =>
    newApiAdapter.checkinStatus(origin, structuredClone(credential), {
      now: () => fixedNow,
      probe: { meta, turnstile: true },
      fetch: async (url, init = {}) => {
        if ((init.method || "GET") === "POST") {
          posts += 1
          throw new Error("status check must not post")
        }
        return jsonResponse({ success: true, data: { enabled: true, stats } })
      },
    })

  const pending = await statusWith({ checked_in_today: false, records: [] })
  assert.equal(pending.result.state, "pending")
  assert.equal(posts, 0)

  const done = await statusWith({
    checked_in_today: true,
    records: [{ checkin_date: "2026-12-17", quota_awarded: 250000 }],
  })
  assert.equal(done.result.state, "done")
  assert.equal(done.result.reward, "$0.50")
  assert.equal(posts, 0)
})

test("reward helpers format currency and find today's record", () => {
  assert.equal(formatNewApiReward(250000, meta), "$0.50")
  assert.equal(formatNewApiReward(500000, { ...meta, quotaDisplayType: "CNY" }), "¥7.30")
  assert.equal(
    formatNewApiReward(500000, {
      ...meta,
      quotaDisplayType: "CUSTOM",
      customCurrencySymbol: "BTC",
      customCurrencyExchangeRate: 0.001,
    }),
    "BTC0.001",
  )
  assert.equal(formatNewApiReward(undefined, meta), undefined)
  assert.equal(findTodayReward([{ checkin_date: "2026-12-17", quota_awarded: 42 }], fixedNow), 42)
  assert.equal(findTodayReward([{ checkin_date: "2026-12-16", quota_awarded: 42 }], fixedNow), undefined)
})

test("sub2api adapter detects the OmniAi check-in plugin and claims its daily reward", async () => {
  const probeCalls = []
  const probeFetch = async (url) => {
    probeCalls.push(url)
    if (url.endsWith("/api/v1/settings/public")) {
      return jsonResponse({
        code: 0,
        data: {
          site_name: "OmniAi",
          turnstile_enabled: false,
          version: "0.2.18-upstreamhdr-keylimit",
          registration_enabled: true,
        },
      })
    }
    if (url.endsWith("/api/v1/checkin")) return new Response("404 page not found", { status: 404 })
    if (url.endsWith("/api/v1/redeem/checkin")) return new Response("404 page not found", { status: 404 })
    if (url.endsWith("/api/checkin/status")) return jsonResponse({ code: 401, message: "请先登录" }, 401)
    throw new Error(`unexpected ${url}`)
  }
  const probe = await sub2apiAdapter.probe(origin, { fetch: probeFetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.meta.checkinStyle, "plugin")
  assert.equal(sub2apiAdapter.checkinUrl(origin, probe), `${origin}/checkin/`)

  const calls = []
  let checkedIn = false
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
    if (url.endsWith("/api/checkin/status")) {
      return jsonResponse({
        code: 0,
        data: {
          enabled: true,
          checked_in: checkedIn,
          can_checkin: !checkedIn,
          amount: 10,
          streak: 1,
          period_key: "2026-12-17",
        },
      })
    }
    if (url.endsWith("/api/checkin") && init.method === "POST") {
      checkedIn = true
      return jsonResponse({ code: 0, data: { amount: 10 } })
    }
    throw new Error(`unexpected ${url} ${init.method || "GET"}`)
  }
  const credential = {
    mode: "sub2api",
    accessToken: "omniai-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const pending = await sub2apiAdapter.checkinStatus(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe,
  })
  assert.equal(pending.result.state, "pending")
  assert.equal(calls.some((call) => call.method === "POST"), false)

  const result = await sub2apiAdapter.checkin(origin, credential, { fetch, now: () => fixedNow, probe })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$10.00")
  assert.equal(calls.every((call) => call.headers.Authorization === "Bearer omniai-token"), true)
})

test("sub2api plugin check-in maps already-claimed, paused and expired responses", async () => {
  const credential = {
    mode: "sub2api",
    accessToken: "omniai-token",
    refreshToken: "omniai-refresh",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const pluginProbe = { meta: { checkinStyle: "plugin" } }

  const done = await sub2apiAdapter.checkin(
    origin,
    credential,
    {
      now: () => fixedNow,
      probe: pluginProbe,
      fetch: async (url, init = {}) => {
        if (url.endsWith("/api/checkin/status")) {
          return jsonResponse({ code: 0, data: { enabled: true, checked_in: true, can_checkin: false, amount: 20 } })
        }
        if (url.endsWith("/api/checkin") && init.method === "POST") {
          throw new Error("must not post when already claimed")
        }
        throw new Error(`unexpected ${url}`)
      },
    },
  )
  assert.equal(done.result.state, "done")
  assert.equal(done.result.reward, "$20.00")

  const paused = await sub2apiAdapter.checkin(
    origin,
    credential,
    {
      now: () => fixedNow,
      probe: pluginProbe,
      fetch: async () => jsonResponse({ code: 403, message: "每日签到已暂停" }, 403),
    },
  )
  assert.equal(paused.result.state, "failed")
  assert.equal(paused.result.message, "站点未启用签到功能")

  const calls = []
  const refreshed = await sub2apiAdapter.checkin(
    origin,
    credential,
    {
      now: () => fixedNow,
      probe: pluginProbe,
      fetch: async (url, init = {}) => {
        calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
        if (url.endsWith("/api/v1/auth/refresh")) {
          return jsonResponse({ code: 0, data: { access_token: "new-token", expires_in: 3600 } })
        }
        if (url.endsWith("/api/checkin/status")) {
          if (calls.filter((call) => call.url.endsWith("/api/checkin/status")).length === 1) {
            return jsonResponse({ code: 401, message: "登录已过期，请重新登录" }, 401)
          }
          return jsonResponse({ code: 0, data: { enabled: true, checked_in: false, can_checkin: true, amount: 10 } })
        }
        if (url.endsWith("/api/checkin") && init.method === "POST") {
          assert.equal(init.headers.Authorization, "Bearer new-token")
          return jsonResponse({ code: 0, data: { amount: 10 } })
        }
        throw new Error(`unexpected ${url} ${init.method || "GET"}`)
      },
    },
  )
  assert.equal(refreshed.result.state, "claimed")
  assert.equal(refreshed.credential.accessToken, "new-token")
})

test("sub2api adapter detects the OpenMinds daily claim API and claims it", async () => {
  const probeFetch = async (url) => {
    if (url.endsWith("/api/v1/settings/public")) {
      return jsonResponse({
        code: 0,
        data: {
          site_name: "OpenMinds 公益站",
          turnstile_enabled: true,
          version: "0.2.29",
          registration_enabled: true,
        },
      })
    }
    if (
      url.endsWith("/api/v1/checkin") ||
      url.endsWith("/api/v1/redeem/checkin") ||
      url.endsWith("/api/checkin/status")
    ) {
      return new Response("404 page not found", { status: 404 })
    }
    if (url.endsWith("/claim/api/status")) return jsonResponse({ error: "请先登录" }, 401)
    throw new Error(`unexpected ${url}`)
  }
  const probe = await sub2apiAdapter.probe(origin, { fetch: probeFetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.meta.checkinStyle, "claim")
  assert.equal(sub2apiAdapter.checkinUrl(origin, probe), `${origin}/claim/`)

  const calls = []
  let claimed = false
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
    if (url.endsWith("/claim/api/status")) {
      return jsonResponse({
        enabled: true,
        claimed_today: claimed,
        claimed_amount: claimed ? 12.5 : 0,
        available: claimed ? 0 : 12.5,
        target_usd: 50,
      })
    }
    if (url.endsWith("/claim/api/daily") && init.method === "POST") {
      claimed = true
      return jsonResponse({ amount: 12.5 })
    }
    throw new Error(`unexpected ${url} ${init.method || "GET"}`)
  }
  const credential = {
    mode: "sub2api",
    accessToken: "openminds-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const pending = await sub2apiAdapter.checkinStatus(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe,
  })
  assert.equal(pending.result.state, "pending")
  assert.equal(calls.some((call) => call.method === "POST"), false)

  const result = await sub2apiAdapter.checkin(origin, credential, { fetch, now: () => fixedNow, probe })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$12.50")
  assert.equal(calls.every((call) => call.headers.Authorization === "Bearer openminds-token"), true)

  const done = await sub2apiAdapter.checkin(origin, credential, { fetch, now: () => fixedNow, probe })
  assert.equal(done.result.state, "done")
  assert.equal(done.result.reward, "$12.50")
})

test("sub2api claim check-in maps full balance, paused, expired and missing interfaces", async () => {
  const claimProbe = { meta: { checkinStyle: "claim" } }
  const credential = {
    mode: "sub2api",
    accessToken: "openminds-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const withStatus = (body, status = 200) =>
    sub2apiAdapter.checkin(origin, credential, {
      now: () => fixedNow,
      probe: claimProbe,
      fetch: async (url, init = {}) => {
        if (init.method === "POST") throw new Error("must not post")
        assert.equal(url, `${origin}/claim/api/status`)
        return jsonResponse(body, status)
      },
    })

  const full = await withStatus({ enabled: true, claimed_today: false, available: 0.005 })
  assert.equal(full.result.state, "done")

  const paused = await withStatus({ error: "每日签到已暂停" }, 403)
  assert.equal(paused.result.state, "failed")
  assert.equal(paused.result.message, "站点未启用签到功能")

  const expired = await withStatus({ error: "请先登录" }, 401)
  assert.equal(expired.result.state, "need_login")
  assert.equal(expired.result.expired, true)

  const unsupported = await sub2apiAdapter.probe(origin, {
    fetch: async (url) => {
      if (url.endsWith("/api/v1/settings/public")) {
        return jsonResponse({
          code: 0,
          data: { site_name: "Other", turnstile_enabled: false, version: "0.2.29", registration_enabled: true },
        })
      }
      if (url.endsWith("/claim/api/status")) return new Response("<html></html>", { status: 200 })
      return new Response("404 page not found", { status: 404 })
    },
  })
  assert.equal(unsupported.status, "unsupported")
})

test("sub2api adapter detects the Jarvis perks check-in API and claims it", async () => {
  const probeFetch = async (url) => {
    if (url.endsWith("/api/v1/settings/public")) {
      return jsonResponse({
        code: 0,
        data: {
          site_name: "贾维斯公益站",
          turnstile_enabled: true,
          version: "0.2.29",
          registration_enabled: true,
        },
      })
    }
    if (
      url.endsWith("/api/v1/checkin") ||
      url.endsWith("/api/v1/redeem/checkin") ||
      url.endsWith("/api/checkin/status")
    ) {
      return new Response("404 page not found", { status: 404 })
    }
    if (url.endsWith("/claim/api/status")) return new Response("<html></html>", { status: 200 })
    if (url.endsWith("/perks/api/status")) return jsonResponse({ error: "请先登录" }, 401)
    throw new Error(`unexpected ${url}`)
  }
  const probe = await sub2apiAdapter.probe(origin, { fetch: probeFetch })
  assert.equal(probe.status, "supported")
  assert.equal(probe.meta.checkinStyle, "perks")
  assert.equal(sub2apiAdapter.checkinUrl(origin, probe), `${origin}/perks/`)

  const calls = []
  let checkedIn = false
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {} })
    if (url.endsWith("/perks/api/status")) {
      return jsonResponse({
        user: { id: 1, name: "tester", banned: false },
        checkin: { done: checkedIn, amount: 340, streak: checkedIn ? 3 : 2, tomorrow: 360 },
      })
    }
    if (url.endsWith("/perks/api/checkin") && init.method === "POST") {
      checkedIn = true
      return jsonResponse({ amount: 340, streak: 3 })
    }
    throw new Error(`unexpected ${url} ${init.method || "GET"}`)
  }
  const credential = {
    mode: "sub2api",
    accessToken: "jarvis-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const pending = await sub2apiAdapter.checkinStatus(origin, credential, {
    fetch,
    now: () => fixedNow,
    probe,
  })
  assert.equal(pending.result.state, "pending")
  assert.equal(calls.some((call) => call.method === "POST"), false)

  const result = await sub2apiAdapter.checkin(origin, credential, { fetch, now: () => fixedNow, probe })
  assert.equal(result.result.state, "claimed")
  assert.equal(result.result.reward, "$340.00")
  assert.equal(calls.every((call) => call.headers.Authorization === "Bearer jarvis-token"), true)

  const done = await sub2apiAdapter.checkin(origin, credential, { fetch, now: () => fixedNow, probe })
  assert.equal(done.result.state, "done")
  assert.equal(done.result.reward, "$340.00")
})

test("sub2api perks check-in maps banned accounts, maintenance and expired login", async () => {
  const perksProbe = { meta: { checkinStyle: "perks" } }
  const credential = {
    mode: "sub2api",
    accessToken: "jarvis-token",
    accessExpiresAt: fixedNow + 3_600_000,
    cookies: [],
    localStorage: {},
  }
  const run = (statusBody, status = 200, postBody = null, postStatus = 200) =>
    sub2apiAdapter.checkin(origin, credential, {
      now: () => fixedNow,
      probe: perksProbe,
      fetch: async (url, init = {}) => {
        if (url.endsWith("/perks/api/status")) return jsonResponse(statusBody, status)
        if (url.endsWith("/perks/api/checkin") && init.method === "POST") {
          return jsonResponse(postBody ?? {}, postStatus)
        }
        throw new Error(`unexpected ${url}`)
      },
    })

  const banned = await run({ user: { banned: true }, checkin: { done: false, amount: 340 } })
  assert.equal(banned.result.state, "failed")
  assert.equal(banned.result.message, "账号已停用（同一人多账号）")

  const maintenance = await run(
    { user: { banned: false }, checkin: { done: false, amount: 340 } },
    200,
    { error: "维护期间签到和补给暂停，下个月初恢复" },
    503,
  )
  assert.equal(maintenance.result.state, "failed")
  assert.equal(maintenance.result.transient, undefined)
  assert.match(maintenance.result.message, /维护期间签到/)

  const expired = await run({ error: "请先登录" }, 401)
  assert.equal(expired.result.state, "need_login")
  assert.equal(expired.result.expired, true)
})
