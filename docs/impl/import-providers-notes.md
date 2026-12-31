# 从 Magpie 导入供应商｜定稿实现说明

- worktree：`/var/www/magpie-daily-checkin-worktrees/kettu-worktree-af809c4c`（分支 `kettu/worktree`）
- 上游：docs/ui/design-system.md（token）、docs/ix/import-providers.md（矩阵）、docs/prd/import-providers.md（GWT）、原型 import-dialog.html
- 用户拍板五条全部落实（①本地子串搜索 ②混排不分组 ③全选/清除限当前结果 ④全局 N ⑤只滚列表）

## 照做项

- **结构**：五行 grid `auto auto auto minmax(0,1fr) auto`，只有 `#import-list` 滚动（`min-height:0; overflow-y:auto; overscroll-behavior:contain`）。标题/状态/搜索/批量/操作常驻，GWT-01 实测（1280/375 视口 + 长列表滚底）末项完整可达、操作区不遮挡。
- **token**：全部引 `:root` 既有变量；`--muted` 按规范新增——浅色 `#5c5c64`、深色 `var(--dim)`，放在 `:root`/`:root[data-theme="dark"]` 主题块内（见「偏离 1」）。尺寸按规范 px 值（36/32 控件、16 复选框、10/6/4 圆角、--row-y 10、pad 20），三档断点（≤390 宽或 ≤500 高、≤390 高）照抄原型。
- **四态**：读取中（列表内旋转弧+「正在读取…」，弧用 24 单位画布 1.7 线宽，reduced-motion 下静止）、来源空（「没有找到可导入的供应商」+搜索禁用）、读取失败（错误色状态行，与空态可区分）、就绪/搜索（「找到 M 个供应商」）。实测：删除 providers.json → 错误态；空 providers → 空态；两者搜索均禁用、提交禁用、取消可用。
- **搜索**：名称或 URL 不分大小写子串匹配（`toLowerCase().includes`），输入即时筛选、焦点留在搜索框、列表回顶；无匹配时列表中心显示搜索图标+「没有匹配的供应商」，行保留在 DOM（hidden）清空即恢复；筛选保留选择，N 不随筛选变化——实测勾 2 项 → 搜 groq →「筛选外已选 2 项」「导入选中（2）」。
- **选择**：已在清单行禁用+中性标签（不降整行透明度，整行 0.55 的旧样式删除）；已关闭可选+黄色标签；两标可并存（DeepSeek off+added 场景截图留证）。全选/清除只作用于当前结果内可选行；操作后焦点转对侧可用操作（all→clear、clear→all）；无可选项时全选禁用，无当前勾选时清除禁用（含 N>0 时）。
- **提交**：N=0 禁用；提交中锁全部控件（按钮+输入全 disabled、`aria-busy`、「正在导入…」，Esc 与遮罩点击均不关闭）；`normalizeUrl` 提交时二次去重（实测选 20、2 个已在清单 → toast「已导入 18 个供应商」）；全部已在清单 → 留窗、状态行「选中的供应商已在清单里」、行刷新为禁用、N 归 0；保存失败沿用 `save(before)` 的回滚+toast 语义，且**保存失败不再报成功**（见「修复 3」）。
- **退出**：取消/Esc/遮罩均不提交；Esc 在搜索非空时也直接关闭（keydown 拦截 preventDefault，对齐矩阵 §3 注）；关闭后焦点回「从 Magpie 导入」触发按钮（`close` 事件）；重开清空搜索与选择、重新读取；迟到响应不覆盖新一轮（`importGeneration` 代次计数，回调前校验代次与 `dialog.open`）。
- **键盘**：DOM 顺序即 Tab 顺序 = 搜索 → 全选 → 清除选择 → 列表可选项（来源顺序）→ 取消 → 导入，禁用项自动跳过（原生行为），与用户纠正后的 §5 线框一致；焦点环 `2px solid var(--action)` 外偏 2、列表行内偏 2 防裁切。
- **未移植**：原型示例数据、模拟时延、场景选择器、主题切换器、main 预览页——生产主题沿用 Magpie 传入机制（`?theme=` / postMessage）。

## 修复项（走查中发现并当场修复）

1. `renderImport` 行对象漏 `disabled` 字段 → 「当前可选」把已在清单行计入、全选会勾选禁用框。补上后全清单场景实测「当前可选 0 项」、三钮全禁。
2. `#import-dialog button, input { color: inherit }` 特异度压过 `.primary` 的 `color: var(--action-fg)`，深色主题主按钮白底白字。删除该行（全局第 88 行已有同语义低特异度规则）。
3. `importSelected` 原来在 `await save()` 后无条件报「已导入 N 个」；改为校验链接确实落库才报成功，保存失败时只有回滚 toast（失败不报成功）。
4. `importSync` 会误删加载态旋转弧；改为仅在有行时管理无匹配提示。

## 偏离与理由

1. **`--muted` 放 `:root` 而非 `#import-dialog` 作用域**：设计规范建议局部新增，但 sloplint 规则 48（floor）对 token 块外颜色字面量判 FAIL，且只放行 `:root`/`[data-theme]` 选择器。移入主题块后增量 FAIL 清零。该变量名无其它组件引用，无视觉外溢；风险是未来全局改 `--muted` 会影响弹框——语义一致，属可接受耦合。
2. **弹框阴影/按钮阴影不新增局部变量**：同理受规则 48 约束。弹框尺寸变了但阴影与既有 `dialog` 基础规则同值（继承即可）；主按钮阴影继承 `.primary` 基础规则（同值 0 1px 2px rgba(10,14,20,.16)）。视觉与规范一致，只是不重复声明。
3. **列表排序是服务端既有行为**：`service.mjs readProviders` 按 `localeCompare(name, "zh")` 排序，浏览器按返回顺序渲染（混排不分组指不按状态重排，矩阵 §1）。「来源顺序」以服务端返回为准，本次不改读取边界（PRD §5 P2）。
4. **未采纳矩阵 §4「加载/错误时取消始终可用」之外的控件可用性细节**：错误态/空态下搜索框禁用（矩阵 §4 搜索框行「来源空、错误或 loading 时禁用」），但状态行仍可见；取消始终可点。

## 存量债务（非本次引入，未动）

- sloplint 基线即有 34 FAIL（.primary:disabled 仅 opacity 等 39a 系、.hero/.card 系 box-shadow 颜色字面量 48 系、letter-spacing 67 系等）与 91 REFLEX（4px 刻度外间距）。逐条对照基线 diff 为零新增。修复需动无关组件，超出「不改其它弹框/样式一律 surgical」约束，留待单独的样式清债任务。
- `dialog label:not(.row)` / `dialog input:not(.import-search)` 的 `:not` 豁免是为了不污染新弹框的 label.row 行与搜索框；后续若重构其它弹框可一并收紧。

## 验证记录

- `node --test`：**79/79 通过**（exit 0），仓库根目录，含 sandbox-page/index.html 断言（无需改断言）。
- `node ~/.claude/skills/hallmark/scripts/sloplint.mjs app/style.css`：34 FAIL / 91 REFLEX / 3 WARN；与 HEAD 基线逐条 diff **新增 FAIL = 0**。
- Playwright 双主题走查（`?theme=light` / `?theme=dark`，1280×900 与 375×700）：
  - 打开/加载/就绪/搜索/勾选/全选/清除/无匹配/恢复/筛选外计数/Esc 关闭/焦点回按钮/重开清空/提交成功/部分去重/全部已在清单/错误态/空态/提交锁态/窄视口末项可达，全部通过；
  - 计算值核验：浅色搜索框边框 rgb(92,92,100)=#5c5c64、深色 rgb(176,176,184)=var(--dim)；行间线浅 rgb(236,238,242)/深 rgb(53,53,59)=surface-3；已关闭标浅 #fdf3e2/#8a5300、深 #3a2e1a/#ffb340；主按钮深色 rgb(245,245,247) 底 + rgb(20,20,22) 字；焦点环 var(--action)；
  - 控制台 0 错误。
- 截图（worktree 外本机路径，`C:\Users\Anonymous\`，WSL `/mnt/c/Users/Anonymous/`）：
  - `import-light-open.png` 浅色·20 项混排·已关闭标
  - `import-light-search.png` 浅色·搜索 moon→1 项
  - `import-light-after-import.png` 浅色·导入成功后
  - `import-light-all-existing.png` 浅色·全部已在清单
  - `import-light-narrow.png` 浅色·375px 窄视口
  - `import-dark-all-existing.png` 深色·全禁用态
  - `import-dark-mixed.png` 深色·筛选外已选+修复后主按钮
  - `import-dark-narrow-bottom.png` 深色·375px·末项可达
  - `import-dark-error.png` 深色·读取失败态
