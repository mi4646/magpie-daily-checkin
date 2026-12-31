# Daily Check-in (Magpie local plugin)

[![GitHub stars](https://img.shields.io/github/stars/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/stargazers)
[![GitHub last commit](https://img.shields.io/github/last-commit/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/commits/main)
[![GitHub issues](https://img.shields.io/github/issues/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/issues)

[English](README.md) | [简体中文](README.zh-CN.md)

Adds a **Daily Check-in** page to Magpie. For adapted sites it calls the real check-in API; for every other site it still opens the check-in page in the system default browser with one click.

It **never reads account passwords or the API keys stored in Magpie's `providers.json`**. When API check-in needs a signed-in session, you click **Log in** and the plugin opens a dedicated browser window, captures the site's cookies / login token, and keeps them only on this machine.

## Installation

1. Open Magpie → **Plugins** → **Add a plugin**.
2. Choose this folder:
   `%USERPROFILE%\magpie-plugins\daily-checkin`
3. Open **Daily Check-in** in the sidebar.

A local folder is loaded in place. After changing code, turn the plugin off and on again in Magpie to reload it.

## Install from GitHub

In Magpie's **Add a plugin**, enter the repository URL:

```
https://github.com/mi4646/magpie-daily-checkin
```

## Updates

- **Plugins installed from GitHub**: Magpie updates them automatically. About 30 seconds after startup and then every hour, it compares the latest commit on the repository with the installed version. When auto-update is on in the plugin's settings, a new commit is reinstalled and the plugin restarted automatically. You can also click **Check for updates** on the plugin page.
- **Plugins loaded from a local folder**: files are read in place. After updating the files, turn the plugin off and on again in Magpie to reload it.

### Versioning

`.githooks/pre-commit` increments the `package.json` version automatically when a commit includes code changes: it bumps the patch by default (for example `0.4.0 → 0.4.1`). For a minor or major bump, set the environment variable before committing, e.g. `VERSION_BUMP=minor git commit ...`. Docs-only commits are not bumped; if you manually changed the `version` in `package.json`, that commit skips the automatic bump; `SKIP_VERSION_BUMP=1` disables it for one commit. After cloning the repository, run `npm run hooks:install` once to enable the hook. Magpie's GitHub auto-update compares the latest commit and does not depend on this version number.
- Updates only replace plugin code. `links.json`, `settings.json`, `checkin-state.json`, and `credentials.json` live in Magpie's config directory and are untouched.
- After the plugin host restarts from an update or a plugin off/on toggle, an open Daily Check-in page detects the new build and refreshes itself; frontend-only file changes also refresh it on the next check.
- GitHub API requests without a token are rate-limited per hour. If **Check for updates** says it is rate-limited, wait a while or add a GitHub token in Magpie's **Settings › Network and sharing**.
- To publish a new version, change `version` in `package.json`, commit, and push to GitHub. Magpie still detects updates by repository commit; the version number is only for recognition on the plugin page.

## Import providers from Magpie

The repository ships no personal provider list. On first use:

1. Click **Import from Magpie**.
2. The plugin reads `providers.json` and `plugin-providers.json` from the local Magpie config directory and lists providers that have a public site URL (gateway providers' site address comes from the latter's `api` endpoint).
3. Select the providers to add and click **Import selected**.

Import only reads **names and site URLs** from those two files — never API keys, models, accounts, or other fields. Duplicate sites are deduplicated by domain. You can still change the name, URL, group, and note in **Edit** afterwards.

## Supported sites

The built-in adapters are **New API** and **Sub2API**:

- **New API**: reads `GET /api/status` for `checkin_enabled`, `turnstile_check`, and the quota display settings, then calls `GET /api/user/checkin` for today's status and `POST /api/user/checkin` when a check-in is needed.
  - When New API is detected and check-in is enabled, the card shows today's status and a **Check in** button.
  - When the site has disabled check-in (`checkin_enabled=false`), the card shows **Check-in disabled**.
- **Sub2API**: reads `GET /api/v1/settings/public` and detects which check-in API the site exposes: `/api/v1/checkin`, `/api/v1/redeem/checkin`, the check-in plugin API `GET /api/checkin/status` + `POST /api/checkin` (for example `https://sub.omniai.cc/`), the daily claim API `GET /claim/api/status` + `POST /claim/api/daily` (for example `https://openminds.one/`), or the perks check-in API `GET /perks/api/status` + `POST /perks/api/checkin` (for example `https://jarvisai.to/`). The session comes from the `auth_token` captured after browser login and is renewed with the refresh token when it expires.
  - The plugin check-in API reports today's amount and status, shows the claimed amount as the reward, and never POSTs twice on the same day.
  - The daily claim API reads `claimed_today`, `available`, and `claimed_amount`; a full balance counts as nothing left to claim today.
  - The perks check-in API reads `checkin.done` and `checkin.amount`; banned accounts and maintenance notices show the reason returned by the site.
- **Cloudflare Turnstile**: sites with Turnstile enabled still receive the normal POST; when rejected, the card shows **Web check-in needed**. The card's **Open** button then goes straight to the site's check-in page (`/profile` for New API, `/dashboard` for Sub2API, `/checkin/` for the check-in plugin, `/claim/` for the daily claim API, `/perks/` for the perks check-in API); after you finish verification and check-in there, returning to the plugin page syncs the card to **Already checked in** with the reward.
- **EMRank** is handled by its own Magpie plugin; this plugin does not duplicate it and marks that card **Handled by the EMRank plugin**.
- Other site types are currently treated as plain web links. In **Edit** you can force a check-in mode or turn API check-in off.

## Data storage

All data lives under Magpie's config directory (by default `%USERPROFILE%\.config\magpie\daily-checkin\`):

- `links.json` — links, groups, notes, and check-in mode.
- `settings.json` — auto check-in switch, time settings, and the Turnstile web check-in switch.
- `checkin-state.json` — today's results and the automatic run record (no multi-day history).
- `credentials.json` — site session credentials captured after browser login, mode `0600`, used only on this machine and **never returned to the page**.
- `extension/` — source of the bundled helper extension, synced automatically from the package for temporary loading during automatic web check-in; no manual install needed.
- `chrome-for-testing/` — fallback Chrome for Testing downloaded automatically when no compatible system Edge / Chromium is available (about 220 MB, one-time download); reused for later runs.

This follows the official page-plugin convention (code in the plugin package, data in Magpie's config directory), so **upgrading or replacing plugin code never touches your data**. When upgrading, replace only these code files and never delete the data files:

```
package.json  index.mjs  service.mjs  lib/  page/  app/  extension/
```

## Usage

- **Check in all**: checks in enabled and adapted sites in list order, waiting 1–3 seconds randomly between sites. Sites without a credential or with an expired credential are skipped and marked **Login needed**; no login window pops up automatically. A summary toast appears at the end.
- **Open all**: opens every enabled link in list order in the default browser, about 400 ms apart. The hero progress strip and card statuses update as each link opens, and failures are marked separately.
- **Check in / Retry**: the primary button on a card. If the credential is missing or expired, the site's login waiting dialog opens and check-in continues automatically after login. Other failures show the reason returned by the site. A manual check-in failure is not retried automatically.
- **Log in**: shown when the site has no saved credential or its login has expired; it captures a new session for the site. Once logged in, the card shows a **Logged in** badge instead — use **Clear login** in Edit to switch accounts. It opens a dedicated Chromium window (prefers Edge on Windows, then Chrome / Brave / Vivaldi / Chromium, using a dedicated profile) where you complete the site login. After logging in, click **I've finished logging in** in the plugin dialog: the plugin closes the browser window, reads the saved session and continues. Closing the browser window yourself also triggers the same step. Running the login window without an attached debugger lets Cloudflare/Turnstile checks pass. If no browser is detected, set `browser` in the plugin entry in Magpie's `plugins.json` to the full path of a browser executable.
- **Re-probe**: probes the site's check-in detection API again for unsupported or unreachable sites.
- **Auto check-in**: enabled by default, with one random time per Beijing day between `08:00` and `10:00` for the whole run; you can switch to a fixed time in the settings dialog. If the time is missed (computer or Magpie was off), unfinished sites for that day run on the next startup or when the page opens. Transient failures (network errors / 429 / 5xx) are retried up to two more times later that day; expired logins, Turnstile, and business failures are not retried automatically.
- **Edit**: hover a card and click the pencil to edit inline. You can change the name, URL, group, note, and **Check-in mode** (Auto-detect / Check-in off / New API / Sub2API). If a credential is saved, **Clear login** is available in the editor.
- **Add / enable & disable / reorder / delete / import from Magpie** behave as before. Disabled links do not take part in auto check-in or **Check in all**; deleting a link also clears that origin's credential and today's result.

## Automatic Turnstile web check-in (optional)

For sites with Cloudflare Turnstile enabled (where `POST /api/user/checkin` requires a one-time token generated in the browser), an optional **bundled helper extension** automates the web click. It is **part of this Magpie plugin, not an official or Chrome Web Store extension**, and you do not install it into your own browser:

1. Turn on **Turnstile automatic web check-in** in the **Auto check-in** settings dialog (off by default).
2. The plugin prefers the system's Edge on Windows (then other installed Chromium browsers) and launches an isolated automation window with the bundled helper extension loaded via the command line; no manual **Load unpacked** step and no changes to your everyday Chrome. If no compatible system browser is available, it downloads Chrome for Testing into `chrome-for-testing/` (about 220 MB, one-time).
3. When API check-in reports **Web check-in needed**, that automation window opens the site; the helper writes the plugin's current session cookies for that site and clicks the site's own **Check in now** button, letting the official Turnstile widget run in a real browser. The plugin polls the check-in status, closes the window once it sees success, updates the card to **Already checked in** with the reward, and refreshes the saved session.
4. The helper only acts on pages whose URL hash has `dk-auto=1`; it fetches the current site session cookies from the plugin's loopback address and writes them only to that site, and it never sends data elsewhere. If Cloudflare asks for an interactive Turnstile checkbox, the helper clicks the checkbox through the browser debugging protocol and detaches immediately; if that fails, the button cannot be found, or no compatible browser is available, the window stays open for about 2 minutes so you can tick it manually, then closes on timeout and falls back to the manual **Web check-in needed** flow (Open, check in manually, then automatic sync).
5. To use another compatible browser instead of the preferred system browser, set `browser` in the plugin entry in Magpie's `plugins.json` to the full path of Edge / Chromium / Chrome for Testing; otherwise it falls back to manual web check-in.

## Service and security

- The local service listens only on `127.0.0.1:3497` and is not exposed to the network.
- The Magpie page is sandboxed and cannot launch the system browser directly. It navigates to the local service, which opens pages through the OS protocol handler:
  - Windows: `rundll32.exe url.dll,FileProtocolHandler <url>` (passed as an argument array, so `&` and `|` in URLs are not interpreted by a shell)
  - macOS: `open <url>`
  - Linux: `xdg-open <url>`
- Write operations, opening links, and check-in endpoints require the random per-process token generated at service startup; the service also validates `Host` and `Origin`.
- Only `https://` links without embedded credentials are accepted. Probing and check-in requests only go to the origin of a saved link.
- Login credentials are stored only in `credentials.json` (`0600`), never returned to the page, and never logged. The page only sees whether a login is saved.
- The dedicated browser profile is at `%LOCALAPPDATA%\magpie\daily-checkin-browser-profile` on Windows or `~/.config/magpie/daily-checkin-browser-profile` on macOS / Linux, separate from the EMRank plugin's profile.
- If port 3497 is taken by another program, set `port` in the plugin entry in Magpie's `plugins.json`, then turn the plugin off and on again.
- Magpie may start two plugin hosts at once. A later host retries when the port is busy instead of failing to load; only the host that owns the port runs the auto check-in scheduler.

## Local tests

```bash
node --test test/*.test.mjs
```

## Known limitations

- Auto check-in only runs while Magpie (the plugin host) is running. It does not run after Magpie is fully quit; it catches up on the next startup.
- Not every site is adapted yet: New API and Sub2API (including the `sub.omniai.cc` check-in plugin API, the `openminds.one` daily claim API, and the `jarvisai.to` perks check-in API) are supported; other sites need their own adapters and unadapted sites continue to open as plain pages.
- Turnstile sites have no reliable pure-API automation. The bundled helper extension tries to click an interactive Turnstile checkbox automatically; if that fails, the automation window stays open for about 2 minutes for a manual tick, and otherwise you need to check in manually later.
- **Open all** only means the web page was opened, not that check-in succeeded. API check-in results only reflect what the site API returned, not any additional tasks inside the page.
- The browser login window needs a graphical environment; desktopless Linux (no `DISPLAY`) cannot capture a login session.
- Login sessions expire. When they do, the card shows **Login needed again**; click **Log in** to refresh it.
- The default browser opens new tabs one by one and may steal focus repeatedly; that is the behaviour of the OS protocol handler, and the plugin does not control browser windows.
- Importing from `providers.json` imports each provider's API domain root; if the check-in page lives at another path, click **Edit** and change it to the exact URL.
