# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Magpie desktop users who keep a personal list of AI provider sites (often free "公益站") and check in daily. They arrive at the plugin page inside Magpie, usually for one quick pass at the start of a session or to check today's automatic results. First-time users install the plugin from GitHub and may have no list yet.

## Product Purpose

Open every enabled provider check-in page in the OS default browser, and perform real API check-in for adapted sites (currently New API and Sub2API, including the OmniAi check-in plugin), with an optional daily automatic run. Success means adapted sites report an accurate outcome (signed / already signed / needs login / needs manual web check-in / failed) and the other pages are open in seconds; the plugin never reads account passwords or Magpie API keys.

## Positioning

A local check-in dispatcher and launcher: it opens pages, and for adapted sites calls the site's own check-in API using a locally saved session. It does not read account passwords or `providers.json` API keys, does not store multi-day history, and does not claim success beyond what the site API returns. Credentials stay in a local `credentials.json` (`0600`) and are never sent back to the page.

## Operating Context

Runs as a Magpie page plugin on Windows; the sandboxed page hands off to a loopback service on 127.0.0.1. The host passes light or dark theme. Users keep a short list — typically around 5–15 links, one or a few groups — and add links occasionally. Provider names mix Chinese and Latin script. "全部打开" opens tabs with about 400 ms between them; "全部签到" and automatic check-in use 1–3 s gaps.

Automatic check-in defaults to enabled, choosing one random time per Beijing day in 08:00–10:00 (fixed time is also available), with same-day catch-up after a missed time and at most two retries for transient failures.

## Capabilities and Constraints

- The repo ships no personal provider list; users import site origins from Magpie's providers.json (deduped by domain) or add links manually.
- Links carry name, https URL, group, note, enabled flag, order, and a check-in mode (`auto` / `off` / adapter id). Disabled links sort after enabled ones within their group and do not take part in batch or automatic check-in. Delete asks for confirmation and can be undone; deleting also clears that origin's credential and today's result.
- Only https URLs without embedded credentials are accepted. The server enforces Host, Origin, and a per-process token, and caps the list at 200 links.
- Adapters: New API is built in (`GET /api/status`, `GET/POST /api/user/checkin`), and Sub2API is built in (`GET /api/v1/settings/public`, then `/api/v1/checkin`, `/api/v1/redeem/checkin`, the check-in plugin API `GET /api/checkin/status` + `POST /api/checkin`, the daily claim API `GET /claim/api/status` + `POST /claim/api/daily`, or the perks check-in API `GET /perks/api/status` + `POST /perks/api/checkin`); EMRank is intentionally left to its own plugin; other sites remain page-only for now. Turnstile failures are shown as "需网页签到".
- Browser login uses a dedicated persistent Chromium profile (separate from EMRank's) and captures host cookies plus auth-related localStorage entries; captured credentials are saved locally with mode `0600` and never returned to the page.
- Data files in the Magpie config directory: `links.json`, `settings.json`, `checkin-state.json` (today only), `credentials.json` (`0600`). Upgrading plugin code must not lose them.
- The frontend is plain ES modules and CSS: no build step, no CDN, no runtime dependency. The local service serves the files.
- UI language is Chinese (zh-CN). Light and dark themes are both supported and must meet WCAG AA.

## Brand Commitments

Name: 每日签到 / Daily Check-in. Icon: a calendar with a check mark. Voice: plain and direct about limits — it opens pages and calls adapted check-in APIs; it does not verify anything beyond the site's own response.

## Evidence on Hand

No bundled demo data. On the author's machine: 12 links in one group ("公益站"), several New API deployments, one EMRank link handled by its own plugin, a few unreachable or unsupported sites. Icon at app/icon.svg and page/icon.svg.

## Product Principles

1. The daily one-click pass is the product; everything else is maintenance.
2. Never imply a check-in succeeded without the site API saying so.
3. Credentials stay local and minimal: adapted-site sessions only, never sent to the page or logs.
4. Fit inside Magpie: fast, quiet, familiar; no build step, no new runtime dependencies.
5. Show the real list and real today's status, not a decoration of it.

## Accessibility & Inclusion

Both themes must reach AA contrast for text and icons. Controls are keyboard reachable with visible focus. Motion respects reduced-motion. System fonts only (offline, no downloads).
