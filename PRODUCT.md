# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Magpie desktop users who keep a personal list of AI provider sites (often free "公益站") and open them daily to check in. They arrive at the plugin page inside Magpie, usually for one quick pass at the start of a session. First-time users install the plugin from GitHub and may have no list yet.

## Product Purpose

Open every enabled provider check-in page in the OS default browser, in list order, with one click. Success means the pages are open in seconds and the user can work through them; the plugin never touches credentials and never claims a check-in succeeded.

## Positioning

Only a dispatcher: it opens pages and nothing else. No account, cookie, or password is read or stored, and no result is judged. The list stays in the user's Magpie config directory, and provider sites can be imported from the user's existing Magpie providers without touching API keys.

## Operating Context

Runs as a Magpie page plugin on Windows; the sandboxed page hands off to a loopback service on 127.0.0.1. The host passes light or dark theme. Users keep a short list — typically around 5–15 links, one or a few groups — and add links occasionally. Provider names mix Chinese and Latin script. "全部打开" opens tabs with about 400 ms between them.

## Capabilities and Constraints

- The repo ships no personal provider list; users import site origins from Magpie's providers.json (deduped by domain) or add links manually.
- Links carry name, https URL, group, note, enabled flag, and order; disabled links sort after enabled ones within their group. Delete asks for confirmation and can be undone.
- Only https URLs without embedded credentials are accepted. The server enforces Host, Origin, and a per-process token, and caps the list at 200 links.
- The frontend is plain ES modules and CSS: no build step, no CDN, no runtime dependency. The local service serves the files.
- Data lives in links.json under the Magpie config directory (or a configured dataDir); upgrading plugin code must not lose it.
- UI language is Chinese (zh-CN). Light and dark themes are both supported and must meet WCAG AA.

## Brand Commitments

Name: 每日签到 / Daily Check-in. Icon: a calendar with a check mark. Voice: plain and direct about limits — it opens pages, it does not verify check-in.

## Evidence on Hand

No bundled demo data. On the author's machine: 8 links, one group ("公益站"), names 4–15 characters, notes unused, 32 providers in providers.json (30 visible). Icon at app/icon.svg and page/icon.svg.

## Product Principles

1. The daily one-click pass is the product; everything else is maintenance.
2. Never imply a check-in succeeded.
3. Local and credential-free by construction.
4. Fit inside Magpie: fast, quiet, familiar.
5. Show the real list, not a decoration of it.

## Accessibility & Inclusion

Both themes must reach AA contrast for text and icons. Controls are keyboard reachable with visible focus. Motion respects reduced-motion. System fonts only (offline, no downloads).
