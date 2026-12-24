# AUDIT-LOG

## 2026-12-23 — 新增「本次对话消耗」（会话云端花费）功能，v1.2.0

**需求**（用户原话摘要）：在用量区插入本次对话所消耗的余额显示；默认规则仅云端模型，本地模型不显示；单独给每一轮对话算消耗（再汇总）。

**变更**（全部客户端侧，Host 零改动）：

- `client.js`
  - 新增纯函数段（经 `internals` 导出供无头测试）：`readMessageUsage`（防御式读消息用量，miss 缺省 = input − hit）、`messageModelText`、`isCloudModelText`（仅 `deepseek` 计云端）、`pricesFromTodayUsed`（取官方用量导出 rows 的真实单价，`input_tokens` 兜底 miss）、`defaultPricesPerToken`（¥2/¥0.2/¥3 每百万 token 兜底）、`resolvePrices`、`computeSessionCost`（逐轮累加，跳过无用量/非云端消息）、`extractConversationMessages`/`pickMessages`（防御式消息列表）、`shortModelName`、`safeHookRead`。
  - `readTodayUsed` 保留 `rows`（原先丢弃，导致拿不到单价）。
  - `BalancePill` 新增 `useConversation`/`useChat` 两个 dock 标准 hook（无条件调用保 hook 顺序；缺失或形状异常时静默降级为无消息）。
  - pill 金额后追加「· 本次 ¥X.XX」段（仅 cloudCount > 0 时）；aria 标签带上本次消耗；详情卡片加「本次对话消耗」行 + 近 8 轮逐轮明细 + 口径说明注释行。
  - zh/en 文案各加 6 键（pill.session、pop.session、pop.session.turns、pop.session.note、pop.turn、title.session），保持字典对称（manifest 测试硬门禁）。
- `test/session-cost.test.mjs`（新增）：8 个用例覆盖上述纯函数。注意 vm 沙箱返回的对象/数组原型异主，strict deepEqual 会误判，比较一律走 JSON。
- `package.json`：1.1.0 → 1.2.0，description 追加功能说明。
- `locale/zh.json`、`locale/en.json`：meta.description 追加功能说明。
- `README.zh.md`、`README.md`：新增「本次对话消耗 / Session cloud spend」节。

**验证**：

- `node --test test/*.test.mjs`：64/64 通过（含新增 8 例）。
- `node --check client.js` 通过。
- `set_plugin include:deepseek-balance` false→true 重载 applied，无警告；GUI 截图确认无崩溃（当前会话为本地模型，pill 按规则隐藏，属预期）。
- **未验证**：云端模型会话下的真实数字与渲染（需用户切到 deepseek 模型实测）。消息用量字段名按多种候选防御式读取，若真实形状不在候选内，段会静默不显示（不崩）。

**已知限制**：单价取「今日」导出的当前时段价，估算历史轮次为近似；纯本地会话不显示该段（按用户规则）。
## 2026-12-23 —「本次对话消耗」改为宿主侧事件流计算（修复不显示）

**症状**：v1.2.0 上线后用户实测（云端 DeepSeek-V4.1-Flash 会话）「· 本次 ¥X」段不显示；临时诊断通道显示 dock hook `useConversation()`/`useChat()` 返回的快照里没有 messages/items/turns 数组（n=0），客户端逐轮计算拿不到数据。
**根因**：该 DSH 版本客户端 hook 提供的消息快照不含消息列表（契约未公开，猜 asar 内 src/types 文件名均落空）；权威的逐轮用量在宿主侧会话事件流：`assistant/message` 事件的 `data.usage`（TokenUsage：inputTokens/outputTokens/cacheReadTokens…）+ `data.message.source.{provider,model}`（经 cordis_inspect 的 sessionData 服务契约取得）。
**变更**：
- 新增 `lib/session-cost.js`（宿主侧）：`computeSessionCost(events, prices)` 折叠事件流逐轮计费（仅计带 usage 且 provider/model 含 deepseek 的 assistant/message；miss = input − cacheRead）；`pricesFromRows/resolvePrices` 优先官方用量导出 rows 的真实单价；`createSessionCostService` 经 `ctx.sessionData.open(id,{mode:'read'})` + `snapshotEvents()` 读会话。
- `lib/http.js`：路由加 `sessionId` 参数，响应带 `sessionCost` 字段；移除临时 diag 诊断通道。
- `index.js`：inject 加 `sessionData`；接线 sessionCost 服务。
- `client.js`：移除 hook 读取与 diag effect；`BalancePill` 加 `sessionId` prop，fetch URL 带 `sessionId`，缓存键含 sessionId（防会话串扰）；读 `payload.sessionCost` 显示；删除已无引用的客户端纯函数群与 internals 导出。
- 测试：`test/session-cost.test.mjs` 重写为宿主 lib 直测（同 realm）；`http.test.mjs` 补 sessionId 透传用例并更新响应断言。
**验证**：64/64 单测通过；`node --check` 全过；`set_plugin` 重载 applied 无警告；diag.log 已删。
**待验证**：用户 GUI 最终渲染（client.js 有改动，需 F5）。

## 2026-12-23 — 修复「余额 pill 整个消失」：首渲染空指针崩溃

**症状**：路由驱动重构上线后，云端会话底部余额 pill 完全不显示（连之前的 ¥ 余额也没了）。
**根因**：`BalancePill` 渲染体把 `sessionCost` 改成可空值（首渲染时 fetch 未返回 → null），但渲染体里四处直接读 `sessionCost.cloudCount`——首渲染必抛 TypeError，occupant 崩溃，pill 整体消失。旧版该值恒为对象故未暴露。宿主侧无问题（路由探测 401 vs 不存在路径 404 对比确认已注册）。
**变更**：`client.js` 的 `sessionCost` 空值兜底改为零形对象 `{ total: 0, cloudCount: 0, turns: [] }`，所有读取点自然安全。
**验证**：`node --check` 过；`set_plugin` 重载 applied 无警告；待用户 F5 复验。

## 2026-12-23 —「本次」移到消息行内联；底部 pill 与详情卡片还原

**用户要求**：本次消耗要渲染在对话最新一条消息行（「用量」之后、时间之前），底部不要；底部 pill 与点击弹窗还原成功前外观。
**变更**：
- `client.js`：删除 pill 金额后的「· 本次」段、aria 拼接、详情卡片「本次对话消耗」行 + 逐轮明细 + 口径注释、zh/en 字典 4 键（pop.session/pop.session.turns/pop.session.note/pop.turn）；`.dsb-session` CSS 换为 `.dsb-msg-session`。
- 新增消息行内联 effect：TreeWalker 找文档中最后一个纯 HH:MM 时间标签叶子节点，`insertBefore` 插入「· 本次 ¥X.XX」span（用量 pill 紧邻该标签之前，故天然落在用量之后）；MutationObserver + 250ms 防抖跟随新消息；零形兜底用模块级冻结常量 `NO_SESSION_COST` 保 effect 依赖身份稳定；找不到标签静默跳过。
- `locale/zh.json`、`locale/en.json` meta.description 尾句改写为消息行内联口径。
**验证**：`node --check` 过；64/64 单测过；双 locale JSON 合法；`set_plugin` 重载 applied 无警告；待用户 F5 复验。
**已知限制**：消息行插入是对宿主已渲染 DOM 的装饰（该位置无插槽），React 重渲染后由 MutationObserver 补插；仅最新一条消息行显示。

## 2026-12-23 — pill 消失真凶：effect deps 的 TDZ；补无头验证 harness

**症状**：消息行内联版上线后底部 pill 再次消失（用户两次反馈）。
**根因**：消息行 `useEffect` 的依赖数组 `(eligible, sessionCost, t)` 在渲染期求值，而 `sessionCost` 的 const 声明位于全部 effect 之后 → 每次渲染 TDZ ReferenceError → 组件崩溃。此前 node --check 与 64 单测都过，因为二者都不执行组件渲染。
**变更**：`current/wallets/hasWallets/todayUsed/sessionCost` 推导块上移到所有 effect 之前（附注释说明 deps 求值时机）。
**验证（先验证后交付）**：新增无头 harness（tmp-dsh/DSH-TEMP-dsb-harness.mjs）：mini-React shim + 假 DOM，验证 ① 首渲染（data=null）不抛且 pill 在、无 dsb-session 残留；② 有数据分支渲染余额且无残留；③ 消息行 span 插入到时间标签前；④ observer 自触发无操作终止（循环不再无限）；⑤ span 被移除后 observer 重插。5/5 PASS；64/64 单测过；node --check 过；set_plugin 重载 applied 无警告。
**教训入账**：PROGRESS 新增「effect deps TDZ」与「客户端组件崩溃面需无头 harness」两条。

## 2026-12-23 — 消息行内联段升级：金币图标+金额、原生字体、点击详情弹窗

**用户反馈**：「· 本次 ¥X.XX」文字版字体与 DSH 原生不符；要求去掉「本次」文字与「·」前缀，改画金币图标；字体颜色渲染跟随该行原生样式；点击可展开消耗详情，弹窗与选中态交互同 DSH 原生 UI 逻辑；仅最新一条消息显示（已满足）。
**变更**：
- client.js 消息行 effect 重写：插入段改为「金币 SVG（与底部 pill CoinIcon 同款 artwork）+ 金额」，无文字无前缀；插入时读取该行用量 pill 的 getComputedStyle（fontSize/fontFamily/color/fontWeight）逐字段复制到段上，保证与原生渲染一致；段带 role=button/tabindex/aria-label/data-cost（costKey=cloudCount:total:turns.length，用于无操作终止判定）。
- 点击段展开/收起详情弹窗（document.body 下 fixed 定位，锚点上方、靠边夹取）：头部金币+「本次对话消耗」+总额；分隔线；行网格=总额行+近 8 轮逐轮明细（第 N 轮 · 模型标签 → 金额）。弹窗配色全部走主题令牌：背景 --dsw-alias-bg-overlay、边框/分隔线 --dsw-alias-border-l1、文字 --dsw-alias-label-primary/secondary（测试门禁：CSS 规则内禁止十六进制色值，仅金币 artwork 例外）。
- 交互同原生弹窗逻辑：再点段关闭、点击段/弹窗外部 pointerdown 关闭、Escape 关闭；sessionCost 变化（costKey 变）时关弹窗重建段；effect cleanup 移除段与弹窗、解绑 observer 与全局监听。
- locale zh/en 补回 pop.session / pop.turn 两键（弹窗标题与逐轮行标签）；meta.description 同步改写为金币图标+弹窗描述。
**验证**：无头 harness 升级到 v2（假 DOM 支持 setAttribute/事件派发/previousElementSibling/contains/createElementNS/getComputedStyle/body appendChild），10/10 PASS：首渲染、有数据渲染、金币段插入（svg+金额+原生样式复制+data-cost）、observer 无操作终止、弹窗打开含总额与逐轮行、再点关闭、外部 pointerdown 关闭、Escape 关闭、移除后重插、cleanup 清理。64/64 单测过（含 manifest 主题令牌门禁）；node --check 过；set_plugin 重载 applied 无警告。
**门禁提醒**：manifest.test.mjs:200 禁止 .dsb-* CSS 规则内出现十六进制色值（var() 回退里也不行）——新 CSS 回退一律用嵌套主题变量。

## 2026-12-23 — 消息行 v3：逐条插入、单色线框金币、原生半透明弹窗、缓存拆分明细、聚焦框

**用户反馈（第二轮）**：① 选中无聚焦框；② 弹窗 UI 与 DSH 原生不一致，原版是半透明底；③ 「最新一条有、历史没有」是 bug 要修——历史消息也要显示；④ 弹窗内容不是轮次列表，而是缓存命中扣费/未缓存命中扣费；⑤ 金币图标不要颜色，要符合对话里其他图标的线框风格。
**原生配方取证**（扫 app.asar，脚本 tmp-dsh/DSH-TEMP-dsh-asar-scan.cjs）：DSH 原生菜单/弹窗面板 = `background: var(--dsw-specific-menu)` + `backdrop-filter: var(--dsw-menu-backdrop-filter)` + `box-shadow: var(--dsw-elevation-prominent)` + 0.5px 发丝描边（:after 伪元素）+ `border-radius: var(--dsw-radius-lg)` + 12px/18px 字级；原生用量词典 message.turnUsage.*（缓存命中/未缓存输入/缓存读取/输出）。
**变更**：
- lib/session-cost.js：turns 增加 hitCost/missCost/outCost 三个拆分金额字段（hit×hitPrice 等），向后兼容。
- client.js 消息行 effect 再重写：
  - 逐条插入：findFooters() 找全部助手页脚（叶时间标签且前邻含 'tok' 的用量 pill，跳过本插件已插 span），与 turns 按文档序一一配对（数量不齐时退化为最后一条↔最后一轮）；每条云端回复的行内都插单色金币+该轮扣费。
  - 单色线框金币：circle+¥ 纹 stroke=currentColor fill=none（跟随该行原生文字颜色），与用量 pill/操作栏线框图标同风格；弹窗头部同图标。
  - 聚焦框：`.dsb-msg-session:focus-visible` 用与 pill 同款 outline 配方（--dsw-focus-ring-width/color 回退链）。
  - 弹窗改原生菜单配方（specific-menu 半透明底 + menu-backdrop-filter 毛玻璃 + elevation-prominent 阴影 + 0.5px 描边 ::after）；内容=头部（金币+「本轮扣费」+该轮总额）+ 行网格（缓存命中扣费/未缓存命中扣费/输出扣费/合计），金额缺拆分的旧 payload 自动跳过对应行。
  - 无操作终止升级：place() 先算 DOM 现有 span 的 data-key+nextSibling 签名与目标配对比对，一致直接 return（observer 自触发不死循环）；数量/签名变化才重建。
  - 开合交互不变：再点关闭、外部 pointerdown 关闭、Escape 关闭；cleanup 清 span/弹窗/监听。
- locale zh/en：删 pop.session/pop.turn，增 pop.turn.title/pop.cacheHit/pop.cacheMiss/pop.output/pop.total；meta.description 同步改写。
**验证**：harness v3 11/11 PASS（双消息行逐条插入+各自金额+原生样式复制、observer 终止、弹窗缓存拆分明细、第二条消息弹窗用自己金额、toggle/外部/Esc 关闭、重插、cleanup）；64/64 单测（含 manifest 主题令牌门禁：新 CSS 无十六进制色值）；node --check 过；重载 applied 无警告。
**新坑记录**：app.asar 不能直接 grep（rg 报路径不存在），用 ELECTRON_RUN_AS_NODE=1 的 node 递归 readdir asar 内目录可扫（本次借此取证原生弹窗 CSS 配方）。

## 2026-12-23 — v4：放弃运行时样式复制，CSS 直接镜像原生 .trigger / stat-dialog 配方

**用户反馈（第三轮）**：字体仍不一致；弹窗已正常；鼠标悬停无选中样式；图标比用量 pill 的图标小。
**取证**（asar src 未压缩源码，脚本 tmp-dsh/DSH-TEMP-dsh-usage-src-scan.cjs + 直读 CSS 源文件）：
- 原生用量 pill = TurnUsagePanel.tsx 的 button.trigger：`font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px)`、`font-variant-numeric: tabular-nums`、`color: var(--dsw-alias-label-tertiary)`、`height: calc(28px + delta)`、`padding: 6px 8px`、`border-radius: var(--dsw-radius-sm)`；`.trigger svg { width/height: calc(15px + delta) }`（**图标 15px**，此前我用 12px 偏小）；悬停/展开态 `background: var(--dsw-alias-interactive-bg-hover)`（@media (hover: hover)）。
- 原生弹窗 stat-dialog.module.css：padding 16px、min/max 300/440px、title weight 500 primary、titleRule 0.5px label-l2、details 网格 minmax(76px,auto)/minmax(0,1fr) gap 6px 16px、dt tertiary、dd secondary+tabular+右对齐。
**变更**：
- 删除 buildSegment 里的 getComputedStyle 运行时复制（不确定因素来源），改为 CSS 规则逐条镜像原生 .trigger（含 tabular-nums、tertiary 色、12px 字号、28px 高、6px 8px 内距、radius-sm）。
- 悬停：`@media (hover: hover) { .dsb-msg-session:hover { background: var(--dsw-alias-interactive-bg-hover); } }` + `[aria-expanded="true"]` 同底色（原生展开态钩子）；openPop/closePop 维护 aria-expanded。
- 图标尺寸改 CSS `calc(15px + var(--dsh-content-font-delta, 0px))`，与原生 .trigger svg 一致。
- 弹窗对齐 stat-dialog：padding 16px、宽 300–440px、head 500 字重主色、补 .dsb-msg-pop-rule（0.5px label-l2）分隔线、rows 网格与键值配色对齐原生 dl/dt/dd。
**验证**：harness 12/12 PASS（新增 aria-expanded 跟踪断言）；64/64 单测（manifest 主题令牌门禁：新 CSS 无十六进制）；node --check 过；重载 applied 无警告。
**经验**：要与宿主原生 UI 像素级一致时，直接读宿主未压缩 src 的 CSS module 源文件逐条镜像配方，比运行时 getComputedStyle 复制更确定（复制会漏 font-variant-numeric 等属性，且依赖取值时机）。

## 2026-12-23 — v5：消息行段悬停/选中框高度同步旁边用量 pill 实测高度

**用户反馈（第四轮）**：消息行段的选中框（悬停底色）比旁边用量 pill 的选中框高。
**分析**：静态镜像原生 .trigger 配方在消息行里仍可能与行级覆盖样式不一致；不再继续猜，改为运行时把旁边用量 pill 的 getBoundingClientRect().height 单值复制给消息行段（box-sizing: border-box），悬停/选中框高度与 pill 实测完全一致；布局不可用（无头 harness）时回退 CSS 高度。
**验证**：node --check 过；harness 12/12 PASS；64/64 单测过；重载 applied 无警告。待用户 F5 复验悬停框高度。

## 2026-12-23 — v6：消息行金额段补 user-select: none（与原生统计 pill 禁选一致）

**用户反馈（第五轮）**：用量数字不能鼠标拖动选中复制，金额段可以，不一致。
**变更**：`.dsb-msg-session` 规则补 `user-select: none; -webkit-user-select: none;`（原生统计类 pill 禁选，金额段跟随）。弹窗明细仍保持可选中（原生对话框文本可选）。
**验证**：node --check 过；64/64 单测过；重载 applied 无警告。

## 2026-12-23 — v7 parity：逐属性对齐原生 UI（用户批评「第一条就说了要一致」后的一次性补账）

**用户批评**：第一条需求就写明「要和 DSH UI 保持一致」，但前几轮是用户指一处改一处（字体→悬停→图标尺寸→选中框高度→禁选），没有把一致性当门禁逐条核对。承认流程失误。
**本次逐属性对照原生 TurnUsagePanel.module.css / stat-dialog.module.css 补齐的偏差**：
- 内联段补 `min-width: 0`、`margin: 0 -6px`（原生 `.root + .root` 紧凑簇节奏）、金额 span 补 `.dsb-msg-session-label`（min-width/overflow/ellipsis）、`aria-haspopup="dialog"`。
- 弹窗发丝边改原生 `--dsw-elevation-stroke-color: var(--dsw-alias-border-l1)` + 原生阴影系统，删自加 `::after` 边框；补 `max-height/overflow-x/overflow-y/滚动条变量`；标题行改 `space-between` 并把金币+标题包进 `.dsb-msg-pop-headlabel`（原生 titleLabel 结构）；弹窗标题图标 14px（原生 .titleLabel svg）。
**验证**：node --check 过；harness 12/12 PASS；64/64 单测过（manifest 主题令牌门禁：新增 CSS 无十六进制）；重载 applied 无警告。
**流程教训**：用户给出全局约束（如「与宿主 UI 一致」）时，必须把它翻译成逐条核对清单，在交付前对照宿主未压缩 src 源文件全量过一遍；不允许「用户挑一处改一处」的被动补丁节奏。

## 2026-12-24 — 独立复核修复：计费口径 / 单价来源 / sessionOnly / 缓存与 DOM 扫描（v1.3.2）

**复核发现（不是需求变更）**：

1. **未缓存输入永远为 0（严重）**：DSH `TokenUsage` 是互斥字段（`@deepseek-ai/dsh-llm/src/types.ts`：`inputTokens` 仅未缓存输入，`cacheReadTokens`/`cacheWriteTokens` 另列，`totalTokens=input+output+cacheRead+cacheWrite`）。`eventUsage` 旧公式 `miss = input - hit` 在真实会话把 miss 全 clamp 成 0。实测当前会话 69 条云端消息 69 条 miss=0；同一快照插件 ¥0.37309，正确（按其自己的 flash 低谷价）¥0.51116，少 27%。
2. **官方 rows 从未返回**：`usage.js` 成功返回没有 `rows`，`session-cost.js` 的 `usage.rows` 分支与 `pricesFromRows` 生产路径实际死代码（单测 mock 了 rows 才通过）；`resolvePrices` 永远默认 flash 低谷价，`priceSignature` 永远空。真实 `deepseek-flash` 恰好能匹配硬编码表所以没被发现。
3. **sessionOnly=1 仍触发 usage 导出**：`http.js` 在判断 sessionOnly 前无条件 `usageService.query()`；`sessionCostService.query` 也为取 rows 调 usageService.query。本地 Qwen 会话同样跑耗时 effect，导致全程用本地模型仍每 60s 打一次 platform.deepseek.com 用量导出。桩测：sessionOnly 请求 balanceCalls=0、usageCalls=2。
4. `balanceCache` key 含 sessionId 且永不淘汰，还缓存了整份 sessionCost folds → 内存增长 + 切换会话无法复用余额；每轮末 1.2s `durTick` (sessionOnly) 与 1.5s `hint` (主 fetch 也带 sessionId) 发两次请求、Host 折叠两次，而 `data.sessionCost` 归一化后无人读取。
5. DOM 芯片：两个 `document.body` 全量 MutationObserver/TreeWalker 每 250ms 各扫一遍；第三方 provider 只要名字含 `deepseek` 就被记为官方云端计费；README 宣称的 focus/online 刷新代码里没有。

**修复**：

- `lib/session-cost.js`：`eventUsage` 按互斥口径 `miss = inputTokens + cacheWriteTokens`，`write` 单独返回；`pricesFromRows` 对同一 token 类型多条 rows 用 amount 加权平均（单一价格原样返回）；折叠缓存 signature 改为实际使用的 `{miss,hit,out}` 三元组并按 `sessionId + mode` 区分；`query(sessionId, { allowUsageFetch })` 在 false 时只 `usageService.peek()`，绝不发起 usage 请求；云端判定改为精确 provider 白名单 `deepseek-account` / `deepseek-official`（`isCloudProvider`）。
- `lib/usage.js`：成功结果带 `rows`；新增 `peek()` 只读缓存。
- `lib/http.js`：sessionOnly 时不创建 usageTask；`sessionCostService.query(sessionId, {allowUsageFetch:!sessionOnly})`；发给浏览器的 `todayUsed` 剥掉 rows；主快照现在只做余额+今日已用。
- `client.js`：主 fetch 去掉 sessionId 与 `sessionCost`/`readSessionCost` 死状态；`durCost` 是芯片唯一来源，sessionOnly 仍按会话请求；`balanceCache` 改为 provider 级（最多 4 条、30s TTL，切回先画后按需后台刷新），不再携带 sessionCost；SESSION_COST_CACHE 补真正 LRU touch 与 allTurns+turns 双计数预算；补齐 window focus / online 刷新监听；两个 observer 的 250ms 扫描共享一次带 Mutation 版本号的 `findFooters` 缓存（no-op tick 只扫一次）。
- 测试 64 → 71：补真实 TokenUsage 形态（miss>0 且 hit>0）、第三方便宜 deepseek 名不计费、rows 加权、sessionOnly usageCalls=0/balanceCalls=0、rows 不下发浏览器等回归。`node --check` / 71 单测 / 适配后的无头 harness 全过。
- `README*.md`、`docs/DETAIL*.md`、`locale/*.json`、`package.json`（1.3.2）同步口径。

**未改（设计确认）**：用时仍按 `turn/start → turn/end` 整轮时长赋给同轮每条 assistant/message，多步骤行显示同一整轮值；这是原始需求口径，已在文档写明。`modelPriceTable` 仍只匹配 flash 与 v4-pro 命名，新增官方模型名时需要同步价格表。

## 2026-12-24 — 刷新时机改为「一轮真正结束」而非每个闭合步骤（v1.3.3）

**症状（用户反馈）**：修复期间思考过程里金额插件频繁刷新；用户记忆中的逻辑是“对话完成后刷新一次”。

**根因**：用了 `useProjection('sessionStats').steps` 作为触发信号。`sessionStats.steps` 在每个 `step/end` 递增——一轮长思考/工具调用会闭合几十个步骤；旧 effect 每次 `steps` 增长都清/重设 1.2s (`durTick`) 与 1.5s (`hint`) 计时器。步骤间隔一旦超过计时器就各刷一次，所以一轮内出现几十次钱包请求 + sessionOnly 请求。注释写的“burst 合并”只在步骤间隔 <1.2/1.5s 时成立。

**修复**：
- `client.js`：移除 `useProjection('sessionStats')` / `steps` / `hint` / `durBumpTimer` 及两个步骤驱动 effect。改读根 hook `useSessionStatus`（GlobalStandardProps）：`const running = useSessionStatus(snapshot => snapshot.get(sessionId)?.running)`；只在**同一 sessionId** 上 `running` 由 `true` 变 `false`（turn 完成/失败/取消）时 `setDurTick+1` 与 `setTurnTick+1`，各触发一次余额快照 + sessionCost 刷新。`running=true`（思考/工具步骤期间）不刷新；切换会话或 `undefined→false` 不算。`placeDur` 的配对自愈仅在 `!running` 时进行，避免步骤进行中被自愈拉 Tick。client 插件 inject 列表补 `'uiSession.sessionStatus'`（README 要求的根 hook 生命周期依赖）。
- 保留其它既有触发：冷启动/缓存 TTL/切 provider、点击立即刷新、visibilitychange、window focus、online、120s sessionCost 兜底轮询。
- 文档/ locale / DESCRIPTION 同步为「一轮结束 running true→false 刷新一次，中间步骤不刷新」；`package.json` 1.3.3。

**验证**：`node --test test/*.test.mjs` 71/71；`node --check client.js`；无头 harness 增补 `useSessionStatus` mock 与断言：`running=true` 期间 `fetchLog` 不增长，`running true→false` 只触发 1 次无 sessionId 的钱包请求 + 1 次 sessionId 的 sessionOnly 请求，其余全部原有 harness 断言仍 ALL PASS；重载插件待验证。

## 2026-12-24 — 插件说明去代码英文 + 发布 v1.3.3

- `locale/zh.json` 的 `meta.description` 重写为面向用户的自然中文摘要（308 字）：去掉 `running`/`true`/`false`/`sessionOnly`/`inputTokens` 等代码字段，只保留 DeepSeek 等专有名词；`locale/en.json` 同步为自然英文摘要（887 字）。`package.json` description 同步简化。`docs/DETAIL.zh.md` 的中文正文也去掉 `TokenUsage` 字段名与内部路由参数等实现术语，改为可读表述（技术细节留在 README/代码注释）。
- GitHub `murua233/dsh-plugins` main：提交 `8d6ec4a39733fa739fbf1e2732782c52f4d65987`（同步全部源码/测试/文档/AUDIT-LOG 并更新 README），`index.json` 更新为 v1.3.3、pin 到该提交（commit `0478a91e82893450efb2636b088a91ca47a6a72f`）；Release `v1.3.3` + `deepseek-balance-1.3.3.tgz`（46228 B，SHA-256 2d70d24b…f46，下载校验一致）。
- awesome-dsh-plugin PR #25883 branch `list-deepseek-balance` 更新为 tarball v1.3.3（commit `643d3618b1086f4f069f05a6b1071b93dbb91f05`）。当时 PR 仍 open、无 review/comment；新 head 的 CI check 重新排队，旧 head 的 check 成功（仅 Node20 deprecation annotation）。

## 2026-12-24 — 文案澄清「本条回复扣费」口径（v1.3.4）

- 复核真实 13 分钟 turn（turn 10，76 次 assistant/message）发现：每条消息行的芯片与弹窗计算的是**产生该条回复的那一次模型调用**的 usage（实测最后一条 = ¥0.014148 → 显示 ¥0.0141；该轮 76 条汇总 ≈ ¥0.94367）。数字算术正确，但旧标题「本轮扣费」/英文 "This turn spent" 容易被误读为整轮费用。
- `client.js`：`pop.turn.title` 中文改「本条回复扣费」，英文改 "Spent by this reply"；`aria-label` 随 key 自动更新。
- `locale/*.json`、`package.json` description、`README*.md`、`docs/DETAIL*.md`：说明每条消息的消费只算产生该回复的那一次模型调用、不含同一轮此前中间步骤；用时仍为整轮时长。版本 1.3.4。
- 同时把「工程交付硬规则」写入千问工作台 `AGENTS.md` 与 `docs/QWEN-DELIVERY-RULES.md`。
- 验证：71/71 单测、`node --check`、无头 harness（文案断言更新）通过；重载并截图确认弹窗标题为「本条回复扣费」。

## 2026-12-24 — 改为「本轮回复总扣费」（v1.3.5，用户明确要求）

**用户反馈**：要看的是「一轮回复的总消耗金额」，对话下方显示的那个数字才有一轮总消费的意义；v1.3.4 的「本条回复扣费」只是一个 assistant/message 的最后一步，不是整轮。

**实测（本会话前三轮）**：第 1 轮 50 次模型调用合计 ¥0.2917（最后一步 ¥0.0200）；第 2 轮 218 次合计 ¥2.1459（最后一步 ¥0.0177，正是截图里那个）；第 3 轮 40 次合计 ¥0.5756（最后一步 ¥0.0237）。三轮 308 次调用真实合计 ¥3.0132，而界面三个最后一步数字相加仅 ¥0.0614。根因：`computeSessionCost` 的 `allTurns` 每个 assistant/message 一条，client 把 footer 配对到该条后只用了这条的 `cost`。

**修改**：
- `lib/session-cost.js`：保持 `turns` 为每次模型调用明细（供调试/派生），但 `allTurns` 的每个云端锚点在主循环后回填**按 `turn` 聚合的整轮合计**：`cost`、`hitCost`、`missCost`、`outCost`、`steps`、`input/output/hit/miss`。footer 配对与渲染仍用 `allTurns`，所以旧 client 也立即显示整轮金额；`total` 与 `cloudCount` 口径不变。
- `client.js`：弹窗标题 `pop.turn.title` 改「本轮回复总扣费」/ "Turn total spend"，新增 `pop.turn.titleSteps`（带调用步数，如「（218 步）」）；aria-label 同步用带步数标题。标题与弹窗明细都来自聚合后的 `allTurns` 云端锚点。
- `locale/*.json`、`package.json`（description + 1.3.5）、`README*.md`、`docs/DETAIL*.md` 同步「整轮所有模型调用合计、含工具步骤」口径。
- 测试：新增「同 turn 两个调用 + 下一 turn 一个调用」回归：`allTurns` 每条同轮锚点 cost=¥5（两步合计），steps=2；turn2=¥0.01；整轮聚合之和=总消费，`hitCost+missCost+outCost=cost`。72/72 通过；`node --check` 通过。

**验证**：用本会话真实日志跑新 `computeSessionCost`：turn1 0.29167456 (50 步)、turn2 2.14593224 (218 步)、turn3 0.57564036 (40 步)，与逐条之和一致。Host 插件已通过 `plugin_manager set_plugin include:deepseek-balance false→true` 重载 applied（无警告）；已开页面若仍显示旧数字，刷新一次页面或等下一次刷新（120s 内）即可取到新整轮合计。
