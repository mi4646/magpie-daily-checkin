# 每日签到（Magpie 本地插件）

[![GitHub stars](https://img.shields.io/github/stars/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/stargazers)
[![GitHub last commit](https://img.shields.io/github/last-commit/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/commits/main)
[![GitHub issues](https://img.shields.io/github/issues/mi4646/magpie-daily-checkin?style=flat-square)](https://github.com/mi4646/magpie-daily-checkin/issues)

[English](README.md) | [简体中文](README.zh-CN.md)

在 Magpie 里添加一个 **每日签到** 页面：对已适配的站点调用真实签到接口，其余站点仍然一键交给系统默认浏览器打开签到页。

它**不会读取账号密码，也不会读取 Magpie `providers.json` 里的 API Key**。接口签到需要站点登录会话时，由你点击 **登录**，插件会打开一个独立的专用浏览器窗口，抓取该站的 Cookie 或登录令牌，并且只保存在本机。

## 安装

1. 打开 Magpie → **Plugins（插件）** → **添加插件 / Add a plugin**。
2. 选择这个文件夹：
   `%USERPROFILE%\magpie-plugins\daily-checkin`
3. 打开侧栏的 **每日签到** 页面。

本地文件夹是原地加载的。改完代码后，在 Magpie 里把插件关掉再打开即可重新加载。

## 从 GitHub 安装

在 Magpie 的 **添加插件** 里填写仓库地址：

```
https://github.com/mi4646/magpie-daily-checkin
```

## 更新

- **从 GitHub 安装的插件**：Magpie 会自动更新。启动约 30 秒后以及之后每小时，它会比较仓库最新 commit 和已安装版本；插件设置里开启自动更新时，发现新 commit 会自动重装并重启插件。你也可以在插件页面点击 **检查更新**。
- **用本地文件夹加载的插件**：文件原地读取，更新文件后在 Magpie 里关闭再打开插件即可重载。

### 版本号

`package.json` 的版本号由 `.githooks/pre-commit` 在提交包含代码改动时自动递增：默认递增 patch（例如 `0.4.0 → 0.4.1`）。需要递增 minor / major 时在提交命令前设置环境变量，例如 `VERSION_BUMP=minor git commit ...`。只改文档不会递增；手动修改了 `package.json` 的 `version` 时本次提交不再自动递增；`SKIP_VERSION_BUMP=1` 可临时关闭。新克隆仓库后执行一次 `npm run hooks:install` 启用钩子。Magpie 的 GitHub 自动更新按最新 commit 判断，不依赖这个版本号。
- 更新只替换插件代码。`links.json`、`settings.json`、`checkin-state.json`、`credentials.json` 保存在 Magpie 配置目录，不受影响。
- 更新或开关插件导致插件宿主重启后，已经打开的「每日签到」页面会自动检测到新版本并刷新；只改前端文件时页面也会在下次检查时自动刷新。
- GitHub API 匿名请求每小时有次数限制。如果 **检查更新** 提示被限流，请稍后再试，或在 Magpie 的 **Settings › Network and sharing** 里填写 GitHub token。
- 发布新版本：修改 `package.json` 的 `version`，提交并推送到 GitHub。Magpie 仍按仓库 commit 判断更新，版本号只用于在插件页面辨认。

## 从 Magpie 导入供应商

仓库不自带任何个人供应商清单。第一次使用时：

1. 点击 **从 Magpie 导入**。
2. 插件读取本机 Magpie 配置目录里的 `providers.json` 和 `plugin-providers.json`，列出带公开站点 URL 的供应商（网关类供应商的站点地址来自后者的 `api` 端点）。
3. 勾选要加入的供应商，点击 **导入选中**。

导入只读取这两个文件里的**名称和站点 URL**，不会读取 API Key、模型、账号或其他字段；相同站点会按域名去重。之后仍可在 **编辑** 里修改名称、网址、分组和备注。

## 支持的站点

内置适配器包括 **New API** 与 **Sub2API**：

- **New API**：读取 `GET /api/status` 的 `checkin_enabled`、`turnstile_check` 和额度显示配置，然后调用 `GET /api/user/checkin` 查询今日状态，需要时调用 `POST /api/user/checkin` 签到。
  - 探测到 New API 且站点开启签到后，卡片会显示今日状态和 **签到** 按钮。
  - 站点关闭了签到功能（`checkin_enabled=false`）时，显示 **未开放签到**。
- **Sub2API**：读取 `GET /api/v1/settings/public`，自动探测站点提供的签到接口：`/api/v1/checkin`、`/api/v1/redeem/checkin`、签到插件接口 `GET /api/checkin/status` + `POST /api/checkin`（例如 `https://sub.omniai.cc/`），每日领取接口 `GET /claim/api/status` + `POST /claim/api/daily`（例如 `https://openminds.one/`），或福利签到接口 `GET /perks/api/status` + `POST /perks/api/checkin`（例如 `https://jarvisai.to/`）。登录会话来自浏览器登录后抓取的 `auth_token`，过期时通过刷新令牌续期。
  - 签到插件接口会读取站点返回的今日金额与签到状态，领取后把额度显示为奖励金额，并避免同一天重复 POST。
  - 每日领取接口按站点返回的 `claimed_today`、`available` 与 `claimed_amount` 判断状态和奖励；余额已满时视为今日无需领取。
  - 福利签到接口按站点返回的 `checkin.done` 与 `checkin.amount` 判断状态和奖励；账号停用或维护提示会直接显示站点返回的原因。
- **Cloudflare Turnstile**：开启 Turnstile 的站点仍会正常发送 POST，被拒绝时显示 **需网页签到**；此时卡片上的 **打开** 会直接进入该站的签到页（New API 为 `/profile`，Sub2API 为 `/dashboard`，签到插件为 `/checkin/`，每日领取为 `/claim/`，福利签到为 `/perks/`），你在网页完成验证和签到后，回到插件页面会自动同步为 **今日已签过** 并显示奖励。
- **EMRank** 由其自身插件负责，本插件不重复适配，卡片显示 **由 EMRank 插件签到**。
- 其他站点类型目前只作为普通网页链接；可在 **编辑** 中手动指定签到方式或关闭接口签到。

## 数据存放位置

所有数据保存在 Magpie 配置目录下（默认 `%USERPROFILE%\.config\magpie\daily-checkin\`）：

- `links.json`：链接、分组、备注和签到方式。
- `settings.json`：自动签到的开关、时间设置和 Turnstile 自动网页签到开关。
- `checkin-state.json`：今日签到结果和自动执行记录（不保留多日历史）。
- `credentials.json`：浏览器登录后抓到的站点会话凭据，权限 `0600`，只在本机使用，**永远不会返回给页面**。
- `extension/`：插件内置的辅助扩展源码，由插件自动从包内 `extension/` 同步而来，用于自动网页签到时临时加载，无需手动安装或保留你的改动。
- `chrome-for-testing/`：仅当系统没有可用的 Edge / Chromium 时才自动下载的备用 Chrome for Testing（约 220MB，仅首次需要联网），后续运行直接复用。

这遵循官方页面插件惯例（代码在插件包，数据在 Magpie 配置目录），因此**升级或替换插件代码不会碰数据**。升级时只替换以下代码文件，不要删除数据文件：

```
package.json  index.mjs  service.mjs  lib/  page/  app/  extension/
```

## 使用

- **全部签到**：按清单顺序对已启用且已适配的站点逐个签到，站点间随机等待 1–3 秒。缺少凭据或凭据过期的站点会被跳过并标为 **需登录**，不会自动弹出登录窗口。全部结束后显示汇总提示。
- **全部打开**：按清单顺序在默认浏览器里逐个打开所有启用链接，间隔约 400 毫秒；页头进度条和卡片状态会同步更新，失败项单独标记。
- **签到 / 重试**：卡片上的主按钮。凭据缺失或过期时会打开该站的登录等待窗口，登录成功后自动继续签到；其他失败显示站点返回的原因。手动签到失败不会自动重试。
- **登录**：站点没有保存凭据或登录已过期时显示，用于为站点抓取会话；已登录后卡片改为显示 **已登录** 标记，需要切换账号时在编辑里点 **清除登录**。插件会打开独立的 Chromium 窗口（Windows 优先使用 Edge，其次 Chrome / Brave / Vivaldi / Chromium，使用专用 profile），你在窗口中完成站点登录后，点击插件弹窗里的 **我已完成登录**；插件会关闭浏览器窗口、读取会话并继续签到。手动关闭浏览器窗口也会触发同样的步骤。登录窗口不附带调试器，Cloudflare / Turnstile 验证才能正常通过。如果未自动检测到浏览器，可在 Magpie 的 `plugins.json` 插件条目里把 `browser` 设置为浏览器可执行文件的完整路径。
- **重新探测**：对不支持或不可达的站点重新请求签到探测接口。
- **自动签到**：默认开启，默认按北京时间在每天 `08:00–10:00` 之间随机选一个时刻整轮执行；也可以在设置里切换为固定时间。如果错过设定的时间（电脑或 Magpie 没运行），下次启动或打开页面后会补跑当天未完成的站点。网络错误 / 429 / 5xx 属于临时失败，当天稍后最多自动重试 2 次；登录过期、Turnstile 和业务失败不会自动重试。
- **编辑**：鼠标悬停卡片后点铅笔即可在卡片内编辑。可修改名称、网址、分组、备注和 **签到方式**（自动探测 / 关闭接口签到 / New API / Sub2API）；已保存登录凭据时可在编辑里点 **清除登录**。
- **添加 / 启用与停用 / 拖拽排序 / 删除 / 从 Magpie 导入** 行为与之前一致。停用的条目不参与自动签到和 **全部签到**；删除链接时会同时清除对应站点的凭据和今日结果。

## Turnstile 自动网页签到（可选）

对开启了 Cloudflare Turnstile 的站点（POST `/api/user/checkin` 必须带网页生成的一次性 token），可选用「内置辅助扩展」完成网页点击。它**是本插件自带的辅助脚本，不是 Chrome 商店或第三方的官方扩展**，也不需要你手动安装到自己的浏览器：

1. 在 **自动签到** 设置面板打开 **Turnstile 自动网页签到**（默认关闭）。
2. 插件在 Windows 上优先使用系统自带的 Edge（其次是其他已安装的 Chromium 浏览器）启动独立的自动化窗口，并通过命令行加载内置辅助扩展；无需手动「加载已解压的扩展程序」，也不会改动你的日常 Chrome。只有系统没有可用的兼容浏览器时，才会自动下载 Chrome for Testing 到 `chrome-for-testing/`（约 220MB，只需一次）。
3. 接口签到遇到 **需网页签到** 时，专用自动化窗口会打开站点并让辅助扩展把插件保存的当前会话 Cookie 写入该站点、自动点击站点的 **立即签到** 按钮，让站点自己的 Turnstile 控件在真实浏览器里运行。插件轮询签到状态，成功后关闭窗口并把卡片更新为 **今日已签过** 和奖励，同时刷新保存的会话。
4. 辅助扩展只处理 URL hash 带 `dk-auto=1` 的页面；它从插件本地回环地址读取当前站点的会话 Cookie，只写入该站点，不向外部发送数据。若 Cloudflare 要求交互式 Turnstile 勾选，辅助扩展会通过浏览器调试协议点击勾选框，点击后立即断开调试器；如果自动点击失败、未找到签到按钮或没有可用的兼容浏览器，窗口会多停留约 2 分钟供你在窗口里手动勾选，仍未完成时关闭并回退到 **需网页签到** 的手动流程（点「打开」完成后再自动同步）。
5. 想改用其他兼容浏览器而不是优先使用的系统浏览器，可在 Magpie 的 `plugins.json` 插件条目中把 `browser` 设置为 Edge / Chromium / Chrome for Testing 的完整路径；仍然不可用时会回退到手动网页签到。

## 服务与安全

- 本地服务只监听 `127.0.0.1:3497`，不对外网开放。
- Magpie 页面运行在沙箱中，无法直接启动系统浏览器；页面跳转到本地服务，由服务通过系统协议处理器打开网页：
  - Windows：`rundll32.exe url.dll,FileProtocolHandler <url>`（参数数组传入，URL 里的 `&`、`|` 不会被 shell 解析）
  - macOS：`open <url>`
  - Linux：`xdg-open <url>`
- 写操作、打开链接和签到接口都需要服务启动时生成的随机令牌；服务同时校验 `Host` 和 `Origin`。
- 只接受不带账号密码的 `https://` 链接；探测和签到请求只会访问已保存链接所属站点的源站。
- 登录凭据只保存在 `credentials.json`（`0600`），不会返回给页面，也不会写入日志；页面只能看到是否已保存登录。
- 独立浏览器 profile 位于 Windows 的 `%LOCALAPPDATA%\magpie\daily-checkin-browser-profile`，或 macOS / Linux 的 `~/.config/magpie/daily-checkin-browser-profile`，与 EMRank 插件的 profile 分开。
- 如果 3497 端口被其他程序占用，可在 Magpie 的 `plugins.json` 插件条目里修改 `port`，然后关闭并重新打开插件。
- Magpie 可能同时启动两个插件宿主；后启动的宿主在端口被占用时会自动重试而不会加载失败，只有拿到端口的宿主运行自动签到定时器。

## 本地测试

```bash
node --test test/*.test.mjs
```

## 已知限制

- 自动签到只在 Magpie（插件宿主）运行时生效；完全退出 Magpie 后不会后台运行，下次启动会补跑。
- 尚未适配所有站点：目前支持 New API 与 Sub2API（含 `sub.omniai.cc` 的签到插件接口、`openminds.one` 的每日领取接口与 `jarvisai.to` 的福利签到接口）；其他站点需要单独适配，未适配站点继续只作为普通网页打开。
- Turnstile 站点没有稳定的纯接口自动化；内置辅助扩展会尝试自动点击交互式 Turnstile 勾选框，自动点击失败时窗口会多停留约 2 分钟供手动勾选，错过窗口则仍需手动点一次签到。
- **全部打开** 只表示网页已打开，不代表签到成功；接口签到结果也只反映站点接口的返回，不判断页面内的其他任务。
- 浏览器登录窗口需要图形界面；无桌面环境（例如没有 `DISPLAY` 的 Linux）无法抓取登录会话。
- 登录会话会过期，过期后卡片会显示 **需重新登录**，点击 **登录** 重新抓取即可。
- 默认浏览器会逐个打开新标签，可能反复抢占焦点；这是系统协议处理器的行为，插件不控制浏览器窗口。
- 从 `providers.json` 导入的是供应商的 API 域名根；如果签到入口在其他路径，导入后点击 **编辑** 改为准确地址。
