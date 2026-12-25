# 开发记录 · 最近会话浮层

> **这份是维护者/开发记录，不是用户文档。** 面向用户的说明在仓库根目录的
> [`README.md`](../README.md)。
>
> 这里保留了插件的实现思路、踩过的坑和排错线索 —— 有问题时先看这里，再看源码注释
> （源码里的注释比这份更细）。正文从 0.2.0 时期的那版 README 原样搬来。

---

## 会话行拖拽（与工作区列表同一协议）

- **宿主协议**：官方工作区会话行在 `dragstart` 里 `dataTransfer.setData('application/x-dsh-session', sessionId)`；
  宿主既有插件在 `document` 上监听 `dragstart` 并读取这个类型：
  - `ui-reference`：给可引用的会话输入框显示「引用此对话」落点，`drop` 时往草稿 `addReferences`；
  - `ui-subagent`：给右侧栏的停靠 pane（或将要展开的右侧区域）显示「在侧边栏打开」落点，
    `drop` 时 `sidebarRight.openResource(sessionChatAddress(id), …)` 打开侧边会话。
  所以本插件不直接调用这两个插件的内部 api，只负责发出**同一份拖拽数据** —— 宿主升级落点交互时这里自动跟上。
- **只写哪一种载荷**：工作区里可重排的会话行还会写 `text/plain` 并 `effectAllowed = 'copyMove'`；
  最近会话列表不参与重排，照官方**不可重排**的会话行：只写 `application/x-dsh-session`，
  `effectAllowed = 'copy'`，不写纯文本（避免会话 ID 被拖进任意文本框）。
- **哪些行可拖**：`!row.blank`，与官方行一致；空白「新会话」不可拖。归档视图的行不接拖拽（官方归档行同样不可拖）。
- **行内结构**：`draggable` / `onDragStart` / `onDragEnd` 放在 `.dsh-rs__row`（整行容器）上，
  子按钮仍可正常点击；可拖行加 `user-select: none`。数据在 React 的 `onDragStart` 写入，
  宿主 `document` 监听在冒泡阶段随后读取（已由 `tests/session-drag.browser.test.mjs` 的真实指针拖拽验证）。
- **拖拽预览**：用官方 `useRowDragPreview` 的同款做法 —— 克隆当前行到屏幕外
  `.dsh-rs__drag-preview`（衬侧栏底色、`inert`、`aria-hidden`、去掉 `data-session-id` 和 `data-menu`、
  子控件 `tabIndex=-1`、复制 `--dsh-rs-align`），再 `setDragImage`，偏移取指针在行内的位置；
  `dragend` 或组件卸载时清掉克隆体。克隆体不是 React 子树，不参与渲染。
- **验证**：`node --test tests/session-drag.browser.test.mjs`（`npm test` 会一起跑）。
  用真实 `lib/client.js` + React 18 UMD 在无头 Chrome 里渲染面板，监听官方协议，
  覆盖合成拖拽事件、真实指针拖拽、输入框 / 右侧栏两个落点、空白行不可拖与预览清理。

## 0.3.0 · 行操作与已归档抽屉

- **行操作**：行从 `<button>` 拆成「容器 + 整行跳转按钮 + 操作组」。操作组默认
  `display:none`，靠 `:hover` / `:focus-within` / `[data-menu]` 出现；**占位出现**
  （不是浮在上面盖字），和工作区会话行的 16px 图标 / 10px 间距；右侧多留 4px。
  `Tab` 先到整行按钮，`:focus-within` 让操作出现，再 `Tab` 就能到三枚操作。
- **菜单 / 弹窗**：都是 `createPortal(document.body)`。菜单打开时先渲染在
  `visibility:hidden`，`useLayoutEffect` 量出宽高后再定位（右对齐触发按钮，
  下方放不下就翻到上方，左右夹在视口内），最后才 `data-ready="true"`。
  这样不会被浮层的 `overflow:hidden` 裁掉。
- **服务**：归档 / 置顶 / 取消置顶 / 取消归档走 `ctx.get('workspaces')` 的
  `archiveSession(id,{stopActivity})`、`pinSession(id)` 等方法；重命名 / 分叉走
  `ctx.get('sessions').rename(id,title)` / `.fork({sessionId,increaseTitle:true})`。
  归档运行中的会话时，宿主抛 `workspace/session-active`（错误上的 `rpcError.code`）
  → 换成「停止并归档」确认，再带 `stopActivity:true` 重试。
- **移除**：只写 `localStorage['dsh.recent-sessions.removed.v1']`（id 数组），
  渲染时过滤；撤销即从集合里删掉。
- **已归档抽屉**：绝对定位 + 一层 `overflow:hidden` 的裁切容器（`bottom:0`），
  从 `translateY(101%)` 滑上来；**覆盖**在列表上，不改变列表高度，所以回弹距离
  和它无关。列表行包了一层 `.dsh-rs__rows`，橡皮筋拉的是它的 `translateY`。
  滚轮在 `{passive:false}` 里 `preventDefault`，到底后按
  `pull += deltaY * 0.36 * (0.42 + 0.58 * room)` 渐进阻尼，`PULL_MAX=72` 拉满
  才弹抽屉；停 220ms 没拉满回弹。抽屉露出后滚轮只重置 4.5s 计时器，不收回。
- **易错点**：浮层是开门后才挂上的，滚轮 / scrollend 监听要依赖 `mounted`，
  否则 effect 在列表还没渲染时取到 null、之后不再重跑（表现：滚到底上推没反应）。

## 0.2.0 时期的实现笔记

侧栏底部的**一行入口 + 一个浮层**：入口长在**工作区列表下方、设置上方**（官方
`sidebar.footer.action` 席位），点它，最近的会话按**最后活动时间倒序**从入口**上方**
整块滑出来，盖住工作区列表；点一行直接切过去。

浮层刻意**不像一个浮层**：满宽贴边、**不画自己的底色**（背后那段工作区列表被 mask
抠掉，露出来的就是侧栏自己的背景，macOS 上是"半透明底色 + 原生 vibrancy"，所以颜色
天然一致）、上沿靠 `border-top` 的弧线做出 12px 圆角 + 极小投影收口。目标只有一个：
**看着像侧栏自己多出来的一截**，而不是一个飘在上面的窗口。

> 下面「为什么看不出来是浮层」那节写于中途，当时还没加圆角/投影，正文保留原样，
> 以本节和源码为准。

## 它长什么样

- **入口**：`› 最近会话  12` —— 和下面的「设置」同一款式，就是侧栏多了一行；
  点它展开/收起（状态记在 `localStorage`）
- **展开**：列表从入口上方长出来，盖住工作区列表；入口原地不动（位置不跳）
- **收起方式**：只有两个途径 —— 再点入口，或按 `Esc`。
  **点浮层外不收起**（连续切好几个会话时，不该被手滑点到别处打断）
- **每行两行字**：**会话标题** + `相对时间 · 工作区名`
- **标题前有状态标识**（与官方会话行前面那枚完全同一套语义与配色，见下节）
- **当前会话**整行高亮（`aria-current`）
- **没有滚动条**：列表照常能滚，用上下两段渐隐提示"还有内容"
- **侧栏收起时什么都不留**：没有圆点、没有胶囊、不占位（见下）

## 0.2.0 踩过的坑（别再踩）

按踩到的顺序，每条都花过一轮：

1. **工作区裁切线用渐变色标 → 没法动画。** `linear-gradient(to top, transparent Npx, #000 Npx)`
   是硬边、看着对，但色标不可插值，裁切线只能整段跳变。改用 `mask-size: 100% Npx`
   （配 `mask-repeat: no-repeat; mask-position: top`）+ `@keyframes` 改 `mask-size`，
   才能和卡片的 `transform` 同步跑。
2. **mask 挂在 `mounted` 上 → 收起时工作区标题"啪"一下弹回。** 退场期间一直抠着、
   等卸载才放回来，用户看到的就是闪一下。正确做法：**收起瞬间就撤 mask** —— 那一刻
   卡片还不透明，工作区行是在它**底下**回来的，看不见；等卡片滑走时行已就位。
3. **收回时把 `--dsh-rs-cut` 写成"不抠" → 整个过程工作区内容全露着。** `dsh-rs-cut-out`
   的 `from`/`to` 因此完全相同，卡片（不画底色、透明）滑下来就跟工作区的行/图标叠在
   一起，症状是"浮层像变透明了、图标重叠"。**收回起点必须是当前展开态的裁切值。**
4. **进场用"挂上 → requestAnimationFrame 里摘掉 entering"的两步 → 过渡根本不跑。**
   那个 rAF 可能赶在 React 处理下一批更新之前触发，于是 `mounted=true` 和"摘掉 entering"
   被合并成同一次渲染，浏览器第一次算样式时卡片已在终点位置。改用浏览器原生的
   `@starting-style`，没有时序竞态。
5. **滑动时长写死 → 卡片越高越生硬。** 原型是 210px / 320ms（0.66 px/ms）；真机上卡片
   高度由用户拖出来，写死时长等于让速度随高度变。改成按高度反推、夹在 260–560ms。
   另外卡片行程 = 高度 **+ 溢出量**，而裁切线行程 = 高度 —— 溢出量只能给 2px，给多了
   动画途中工作区文字会比卡片上沿早停一截。
6. **卡片整块滑出但不裁切 → 盖住入口行和「设置」。** 外面必须套 `.dsh-rs__float-clip`
   （`position: fixed; overflow: hidden`，下沿 = 入口行上沿、上沿留 24px 给投影）。
7. **上沿那条线必须写成 `border-top`，不能用伪元素。** 浮层不画底色，圆角是靠上边框的
   弧线 + 阴影轮廓"读"出来的；伪元素画的是直尺线，和 `border-radius` 对不上。
8. **列表上缘渐隐和"标题清晰"不能共存。** 只要上缘有渐隐，停在顶部时第一行就是半透明
   的；去掉它（只留下缘那条），代价是往上滚时最上面那行在浮层上沿被硬切。
9. **`npm ci --legacy-peer-deps` 不装 peerDependencies。** host 半是 TS、要
   `@deepseek-ai/cordis` / `schemastery` 的类型，CI 里就报找不到模块 —— 把这两个包补成
   devDependencies（只用于编译期）。兄弟插件源码是 JS，不做类型检查，所以没这个坑。

## 标题前的状态标识

三种状态是**同一颗 6px 圆点**（10px 槽位、核心 inset 20%），只有颜色与动效不同。
只画**主状态**，优先级与官方 `sessionStatuses()` 逐条对齐：

| 状态 | 视觉 | 什么时候 |
| --- | --- | --- |
| `warning` | **黄点**（`--dsw-alias-state-warn-primary`） | 会话在等你：`question`（等待回答）/ `approval`（等待批准）/ `plan-review`（等待计划确认） |
| `ongoing` | **蓝色呼吸点**（`--dsw-static-deepseek-450`，1.6s 明暗循环） | 正在跑（`running`） |
| `done` | **绿点**（`--dsw-alias-state-success-primary`） | **跑完了但还没打开过**（`completionUnread`） |
| `idle` | 槽位留着，里面不画点 | 其余 |

优先级不是随手排的：**正在等你回答的会话，哪怕同时在跑，也该显示"等你"**（黄 > 蓝 > 绿）。

⚠️ **槽位永远占位**（`.dsh-rs__status` 固定 14px）。踩过一次：idle 写成 `return null`
让没有状态的行少了 14px 前导宽度，标题整排往左跳、和有点的行对不齐。所以 idle 只省略
**里面的图形**，不省略**外面的槽**。

数据取自官方 `uiSession` 服务的 `sessionStatus` 源（`Map<sessionId, {running, pendingInteraction, completionUnread}>`）
—— 就是官方侧栏那枚点用的**同一个事实源**，不是我们从 transport 另推一份。所以"已完成未打开"
的判定（打开即清）、"正在等你回答"的判定都只发生在宿主那一侧，两边永远不会各说各话。

状态对读屏是有语义的，所以每个状态都配了一段 visually-hidden 文案（`运行中` / `等待回答` /
`等待批准` / `等待计划确认` / `已完成`），做法与官方 `SessionStatusDots` 一致 —— 状态不只做成一个颜色。

（0.2.x 曾在控制台挂过 `__dshRecentSessions` 调试抓手，后来移除了；现在状态直接看
侧栏行前的点和 `uiSession.sessionStatus` 快照即可。）

## 为什么"看不出来是浮层"

| 手法 | 具体做法 |
| --- | --- |
| 不画卡片 | 没有 `border` / `border-radius` / `box-shadow`；`left:0; right:0` 满宽贴边 |
| **不画底色** | 浮层 `background: transparent` —— 它**没有自己的颜色**，露出来的就是侧栏自己的背景。这是"颜色不割裂"的关键：macOS 的侧栏是"半透明底色 + 原生 vibrancy"，任何自己调出来的实色（94% 也好、72% 也好）都会比周围实一点/蓝一点 |
| 把背后抠掉 | 工作区列表是别人的 DOM，直接露出来会和浮层文字叠在一起。所以在 `[class*="_regionArea"]` 上挂 `mask-image: linear-gradient(#000,#000)` + `mask-size: 100% Npx`（`mask-repeat: no-repeat; mask-position: top`）：**卡片上沿以下整段透明掉**，上沿硬边、不羽化。用 `mask-size` 而不是渐变色标，是因为**只有它可动画** —— 详见下面「裁切跟随」 |
| 上方留出空白 | 抠除边界抬到浮层上沿**再往上 `REGION_GAP`(14px)**，所以浮层标题和工作区标题之间永远隔着一块干净的侧栏底色 |
| 裁切线的 from 值 | ⚠️ 收回时**必须把 `--dsh-rs-cut` 设成「当前展开态的裁切值」**，不能图省事写成「不抠」。写成不抠的话，`dsh-rs-cut-out` 的 `from` 和 `to` 完全一样 → **全程不抠** → 工作区内容整段露着，而浮层是不画底色的透明卡片，滑下来就和它的行/图标叠在一起（症状：收回时浮层像变透明了、图标重叠）。|
| **裁切跟随（关键）** | 工作区裁切线**跟着卡片上沿走**，和卡片**同一帧启动、同一对时长/曲线**（`@keyframes dsh-rs-cut-in/out` 改 `mask-size`，`--dsh-rs-cut` 是目标值）。所以卡片上沿升到哪，标题就被它的边缘"推着"隐到哪 —— 而不是像"裁切固定"那样一开工就整体消失、卡片从空底里滑出来。两条动画落在同一帧、同参，卡片边缘永远压在裁切线上（差 1–2px 就会让最后一行标题从卡片后面露出来） |
| 上沿圆角 + 投影 | `border-radius: 12px 12px 0 0` + 两段**极小**的 `box-shadow`（`0 -1px 1px / .04` + `0 -2px 8px / .08`，深色模式加重一档）。**因为浮层不画底色，圆角是靠上边框的弧线 + 阴影轮廓"读"出来的** —— 所以上沿那条线必须是 `border-top`（只有 border 会跟着 `border-radius` 在两侧弯下去，伪元素画不出弧线），配 `box-sizing: border-box` 免得吃高度。阴影刻意收得极小：铺大了会把浮层周围压暗，反而显得"浮层的颜色和别人不一样"（实测 10px 之外已完全恢复底色） |
| 上沿一条分隔线 | 就是上面那条 `border-top`：**1px + `--dsw-alias-border-l4`**（浅色 16% 黑 / 深色 20% 白）。外壳自己那些 0.5px + l3 的分隔线在这里偏弱，浮层上沿需要一个能看清的收口 |
| 顶部留白（不跟着滚） | **`padding-top: 5px` 写在浮层自己身上**（`.dsh-rs__float`），不是写在滚动容器上。写在列表上的话这块留白会跟着内容一起滚走 —— 一滚，行就滑进留白、顶到分隔线。现在列表的滚动区从留白以下才开始，**这块留白永远是干净的**，内容只在它下面滚 |
| 顶部几何（算空隙时以哪条线为准） | 自上而下四条基准：**① 工作区列表切割线 = border 0**（裁切线就压在卡片上沿） → **② 阴影外缘 = border −8px** → **③ `border-top` 分隔线 = 0** → **④ 第一行标题顶端 = border +10px**（浮层 5px + 行内 5px）。⚠️ **视觉上的"上沿"是 ②（阴影外缘），不是 ③** —— 按视觉算，标题到上沿是 **②→④ = 18px**。以后调空隙都按 ② 起算 |
| 兜底 | 万一外壳改结构、拿不到浏览区，浮层自动带上 `data-surface="fill"` 自己画底色（macOS 上再加 `backdrop-filter`），功能不受影响 |
| 无滚动条 | `scrollbar-width:none` + `::-webkit-scrollbar{display:none}`；列表用 `mask-image` 做渐隐代替滚动条 —— **只留下缘那一条**（"下面还有"）。上缘一律不加渐隐：只要它存在，列表顶部那一行（停在顶部时是第一行、往上滚过时是半行）就会被糊成半透明，看着就是"标题模糊"。代价是往上滚时最上面那行在浮层上沿被硬切，由那条分隔线收口 |
| 行同款 | 行距、字号、缩进、hover 底色都对齐侧栏自己的工作区行 |
| **开合动画：整卡上滑** | **卡片从自身高度之下滑到位**（`translateY(calc(100% + 6px)) → 0`），位移 = 自身高度，所以是"被从底下推上来"，**不淡入**；曲线 `cubic-bezier(.22,1,.36,1)`（与原型一致）。外面上套一层 `.dsh-rs__float-clip`：`position: fixed`、`overflow: hidden`，下沿正好裁在**入口行上沿**、上沿多留 `CLIP_HEADROOM = 24px` 给投影 —— 没有它，下滑过程中卡片会盖住入口行和「设置」。<br>⚠️ **时长按高度算，不能写死**：`slideTiming()` 用 `SLIDE_PX_PER_MS = 0.66`（原型就是 210px / 320ms）反推，再夹在 260–560ms。写死的话，浮层拖得越高、同样的时长要跑越长距离，起步越快、越生硬 —— 拖到 268px 时是 406ms，和 210px/320ms 的手感才一致。收回时长 = 进场 × 0.88（慢进快出）。时长通过 CSS 变量 `--dsh-rs-slide-in/out` 下发，**卡片过渡、工作区裁切 keyframes、卸载等待三处共用同一个值**。<br>⚠️ **裁切容器下沿有 6px 渐隐**（`CLIP_BOTTOM_FADE`）+ 收起态多滑 6px（`SLIDE_OVERSHOOT`）：否则卡片滑到底时，它的 1px 上边框和投影会停在裁切下沿、在入口那条线上闪一道线，像卡住一样。渐隐只在滑出瞬间起作用；静止时这 6px 落在列表底部留白里，看不见。<br>展开用浏览器原生的 `@starting-style`（新插入元素从这个起始态开始动画，**没有时序竞态**）。⚠️ 别改成"先挂上、`requestAnimationFrame` 里再摘掉 entering"的两步做法：那个 rAF 可能赶在 React 处理下一批更新之前触发，于是 `mounted=true` 和"摘掉 entering"被合并成同一次渲染 —— 卡片一挂上就已经在终点位置，过渡根本不跑，表现是"展开时几乎看不到滑动、也没有速度变化"（这个坑踩过一次，记在这里）。收回打 `data-leaving="true"`，播完（`outMs + 60`）再摘节点。<br>⚠️ 裁切线**只在 `entering` true→false 那一瞬间**播动画（用 `cutPhaseRef` 记上一帧）；否则 effect 一重跑（拖动改高度、几何重算）就会把动画从头重播、工作区标题闪一下。快速连点由 cleanup 清掉 rAF/定时器；`prefers-reduced-motion` 时跳过等待直接摘 |
| **滚动对齐（A′ 松手修正）** | 监听 `scrollend`（Chromium 114+；没有就退化成"最后一次 scroll 之后 120ms"），若停下时不在整行边界，就平滑滚到**最近一行的上沿**。`nearestRowTop(list, maxScroll)` 用每行实测位置算，不假设行高等距，**并跳过 `top > maxScroll` 的"够不着"的行边界**（硬选它只会被夹回 `maxScroll`，等于没对齐）。滚动过程完全交给原生惯性 —— 没有 CSS `scroll-snap-type: mandatory` 那种"咔哒"感。已对齐则不动；`prefers-reduced-motion` 时直接跳、不做平滑 |
| **底部补白按几何算** | `syncListBottomPadding()`：让 `maxScroll = 行合计 + pad − 视口高` 正好是**行距的整数倍** —— 这样最底部本身就是一个合法行边界，A′ 才有的可落。取**最小可行值**（`pad = need ≥ 20 ? need : need + 行距`，`need` 落在 [0, 行距)）→ 滚到底时末尾空白 **20–59px**，比固定值紧；下界 20 是为了躲开下缘那条 16px 渐隐。内容本来就放得下时**不加**补白（短列表末尾不会凭空多一块）。<br>**只在几何变化时算**（拖动结束 / 条目数变化 / 展开 / 窗口缩放），**不在滚动里算** —— `pad` 只跟视口高和行合计有关，滚动一百次也不会变；拖动过程中也不算，免得每帧读 rect、末尾空白跟着抖。<br>穷举 N=3..50 × H=60..900 验证：0 个反例，最坏末行余量 20px |

## 侧栏收起时

**什么都不渲染。** `wide === false` 时组件直接返回 `null`：

- **macOS**：收起时外壳把侧栏整列收成 **0 宽**（`computeColumns()` 里
  `collapsedWidth = darwin ? 0 : 56`），改用 `shell.leading` 席位在内容区左上角画控件 ——
  本节点本就会被裁掉；`measure()` 里还有一道 `width < 80 → 不渲染` 的兜底。
- **Linux / 浏览器等 56px 轨道平台**：靠这个 `null` 兜住，不给细柱子里塞任何东西。

## 挂在哪（两个位置）

```
官方侧栏外壳：品牌行 → 全局面板行 → 工作区/会话浏览区(sidebar.workspaces, single, ui-workspace 独占)
            → 页脚(sidebar.footer.action 列表 + sidebar.settings)
```

1. **入口**注册进 `sidebar.footer.action`（root 作用域 list 席位）—— 位置正是工作区
   下方，而且是官方扩展点：不观察 DOM、不往 React 管的子树里塞外来节点。
2. **浮层本体**用 `createPortal` 挂到 `document.body` + `position:fixed`，坐标从侧栏列
   （`[class*="_sidebarCol"]`）和入口自身量出来。这样既不会被侧栏列的 `overflow:hidden`
   裁掉，也不怕外壳以后给祖先加 `transform`（`position:fixed` 会被 transform 关进盒子里）。

量出来的几何：宽度 = 侧栏列宽；底边 = 入口行上沿（所以入口永远看得见）；
**高度上限 = 工作区浏览区的高度** —— 浮层最多把工作区列表整个接管，
不会往上顶到品牌行或"新的对话"那几行。同一趟还量出浏览区的底边，用来算要抠掉多少。

## 高度拖动

**手柄就是浮层顶边本身，不画任何东西** —— 一个骑在边框上、跨两侧各 4px 的**透明**命中区
（形态照抄官方侧栏分隔线手柄 `_handle`：`cursor:col-resize / width:8px / margin-left:-4px /
absolute`，这里从竖直改成水平：`ns-resize` + 上下各 4px）。

- 往上拖 = 变高（浮层钉在入口上方），下限 120px
- 拖出来的高度存 `localStorage['dsh.recent-sessions.height.v2']`；双击清掉该键回到默认 268px
- 用 Pointer Events + `setPointerCapture`：拖出浮层范围、拖到窗口边缘都不丢事件
- 拖动中给 `<body>` 打 `dsh-rs-dragging`：整页禁选中、光标全程 `ns-resize`
- 键盘可达：手柄是 `role="separator"` 可聚焦节点，`↑`/`↓` 等效拖动（`Shift` 大步），
  `aria-valuenow` 报当前高度

> **存储键带 `.v2`**：旧版是"钉在底部的常驻面板"（默认展开、高度从工作区借空间），
> 新版是"盖在列表上的浮层"（默认收起、高度上限不同）。两种形态的偏好不通用，
> 沿用旧键会让老用户一进来就是摊开的，所以换键、从新默认值开始。

## 数据从哪来（不新建事实源）

直接订阅官方客户端服务：

| 服务 | 用途 |
| --- | --- |
| `sessions.list` | 会话摘要：`title` / `updatedAt` / `running` / `blank` / `retainedBy` |
| `workspaces.list` | `items[].sessionIds`（反查工作区名）、`archivedSessionIds`（排除归档） |

- 排序键就是会话摘要自己的 `updatedAt`，与官方侧栏行上那个相对时间同源；
- 当前会话用 `retainedBy.mainView > 0` 判定，与官方"选中行"永远一致；
- 过滤掉**子代理**会话（不是对话）与**已归档**会话。

## 点击怎么跳

1. 首选 `uiWorkspace.openSession(id)` —— ui-workspace 注册的客户端服务，走官方
   `replaceMain` 路径，含归档校验、引用释放、切回主面板；
2. 拿不到就退回"点官方那一行"：官方会话行带 `data-row-key="session:<id>"`，派发一个
   冒泡 `click`，React 自己的 `onOpen` 接手，语义与手点完全一致。

## 配色 / 箭头

- 颜色全部走宿主 `--dsw-*` token，不硬编码，随主题（浅色/深色）走。
- 入口箭头：**收起 `›`、展开 `⌃`** —— 浮层在入口上方，所以展开时箭头指上去
  （CSS 一行：`.dsh-rs__trigger[aria-expanded="true"] .dsh-rs__caret { rotate: -90deg }`，
  想要"官方惯例"的展开朝下就把它改成 `90deg`）。

## 跟随侧栏：改用 CSS 锚点定位

**症状**：拖侧栏宽度时，浮层边缘慢半拍；交界处每帧闪一条缝。

**原因**：浮层挂到 `body` + `position:fixed`，宽度靠 `ResizeObserver` 量完再写回去。
RO 回调在本帧**排版之后**才触发，`setState` 又要等**绘制之后**才落地 —— 浮层最早下一帧
才用上新宽度；`Math.round(left)` 与 `Math.round(width)` 各自取整，还会让左右各差 1px。

**改法**：把「宽度从哪来」交回布局本身（图解见本节末尾）。

| 谁 | 做什么 |
| --- | --- |
| 侧栏列 | 运行时写一条内联 `anchor-name: --dsh-rs-col`（`ensureColumnAnchor`，只写一次，不是每帧） |
| 入口行 | CSS 里直接 `anchor-name: --dsh-rs-trigger`（`.dsh-rs__trigger` / `.dsh-rs__titlebar`，零 JS） |
| 浮层 | `left: anchor(--dsh-rs-col left)` + `width: anchor-size(--dsh-rs-col width)` + `top: anchor(--dsh-rs-trigger top)` + `translate: 0 -100%` |

浏览器排版时解析 → 和侧栏**同一次布局、同一帧绘制**：没有测量、没有 React 往返、没有取整误差。

**回退**：`ANCHOR_SUPPORTED` 用 `CSS.supports` 探测三项（`anchor-name` / `anchor()` / `anchor-size()`），
不支持时继续走老的「量坐标」路径（照旧写内联 `left/width/bottom`），行为完全不变。
CSS 侧还有一层 `@supports` 保底：只有 `[data-anchor="true"]` 的元素才会命中锚点规则。

### 自检 + 自动降级（为什么必须有）

锚点是**静默失败**的：列上没有 `anchor-name`、名字被占、或宿主把列节点换成了新的，
`anchor()` 都会退化成 `auto` —— 元素跑到静态位置、宽度按内容收缩，**不报错、不 throw**。
`CSS.supports` 只能回答「浏览器会不会」，回答不了「这次到底对上没有」。

所以浮层每次展开后做一次实测对账（`anchorDrift`，布局阶段跑）：

| 检查项 | 正常值 | 失效时的典型值（实测） |
| --- | --- | --- |
| 左边 = 列左边 | 0 | 0（列在 x=0 时看不出来） |
| 宽度 = 列宽 | 0 | **-300**（收缩成内容宽） |
| 底边 = 入口行顶边 | 0 | 0（入口锚点还活着时） |

任一项 > 1px → 隔一帧复核 → 仍然不对就 `setAnchored(false)` **永久降级**成量坐标
（本页面会话内不再尝试），同时摘掉列上的 `anchor-name`、并**同步**重量一次几何，
避免降级那一帧用旧坐标跳一下。

### 遮罩线必须和浮层同源

锚点接管横向之后，浮层的位置由**布局**给，而「把背后工作区抠掉」的那条遮罩仍是 JS 算的。
两者一旦用不同的时间源，就会露馅：

- `bottom` 取的是入口行的**位置**，而 `ResizeObserver` 只在**尺寸**变化时回调；
- 宿主重排（换主题、字体落定、热替换后子树重挂载）会把入口行整体挪几像素、尺寸却不变 → 不回调；
- 于是浮层（实时）和遮罩（旧值）分家，症状是**工作区某一行从浮层顶部的留白里漏出来**，
  而且不自愈 —— 直到你拖一下侧栏、把入口行的宽度改了，观察器才终于响一次。

修法两条一起上：

1. 遮罩改用**现量**的入口行 / 浏览区 rect（与浮层同一来源），不再读 `geo.bottom`；
2. 补一条对 `[class*="_regionArea"]` 的观察（入口行被顶动 = 浏览区高度变了），
   外加浮层挂载后 120ms / 480ms 两次落定期补测。

> 教训：把一部分几何交给浏览器之后，**所有**依赖它的读数都得换到同一个时钟上，
> 否则"一半实时、一半快照"必然在某个角落对不齐。

### 一个被顺手理清的隐含依赖

`--dsh-rs-align`（列表行左内边距对齐入口标题）的 effect 原来依赖 `geo?.width`。
锚点模式下 `geo` 不再随列宽变化，这个依赖就永远不触发了。经核对：它量的是
「入口标题相对浮层左边缘的偏移」，两者都跟着列走，**与列宽无关** —— 所以把依赖
去掉了，并就地写了注释说明为什么可以去掉。

**顺带的好处**：`sameGeometry()` 在锚点模式下把横向字段排除在比较之外 —— 拉侧栏时
`ResizeObserver` 仍然每帧回调，但判等后不再 `setState`，整段拖拽**一次都不重渲染**。

**怎么验**：拖侧栏时浮层左右边缘应与侧栏边缘完全重合（放大到 400% 也不该有 1px 缝）；
DevTools 选中 `.dsh-rs__float-clip` → Computed → `left/width` 显示的是 `anchor()` 解析后的
像素值，随侧栏同步变化。

> 依据：Chromium 125+ 起 `anchor-name` / `anchor()` / `anchor-size()` 全部可用（桌面端就是
> Chromium 内核）；Safari 26 起支持，Firefox 仍在推进 —— 所以探测 + 回退是必需的，不是可选的。

### 图解

- **它到底在哪**：浮层挂在页面最外层，不在侧栏里 —— `images/explain-where.png`
- **为什么慢半拍**：量一次、存一次、排队、下一帧才画 —— `images/explain-lag.png`
- **入口能跟随、浮层不能**：布局给的宽度 vs 自己量的宽度（含三条原生路线）—— `images/explain-native.png`
- **为什么闪**：两块边界差一点点，中间漏一条缝 —— `images/explain-flicker.png`

![它到底在哪](images/explain-where.png)

![为什么慢半拍](images/explain-lag.png)

![入口能跟随、浮层不能](images/explain-native.png)

![为什么闪](images/explain-flicker.png)

## 配置

改 profile 的 `cordis.patch.yml` 里同 `id: recent-sessions` 行：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `maxItems` | 12 | 最多列几条（3–50） |
| `showWorkspace` | true | 是否显示工作区名 |
| `defaultCollapsed` | **true** | 浮层初始是否收起（浮层盖在列表上，默认收起更不挡路） |
| `refreshMs` | 30000 | 相对时间刷新间隔 |

Host 只暴露一个只读配置路由 `/dsh-recent-sessions/api/config`；**会话数据不经过 Host**。

## 开发

```bash
npm install
bash scripts/build.sh      # host tsc → lib/ + client tsdown → lib/client.js
```

装到本机（免重启）：

```bash
dsh plugin --profile desktop add @yfwu2020/dsh-recent-sessions   # 生产：重启后由 bundles 接管
```

或运行时注入 / 热重载：对 AI 说 `dev_inject_plugin {"dir": "<本目录>"}` /
`dev_reload_package {"packageName": "dsh-recent-sessions"}`。

改完 client **不需要刷新 GUI 窗口**（桌面版 0.2.1 起实测如此）。

链路是这样的：`dsh-client-hmr` 常驻在 Web/桌面组合里，每 `pollIntervalMs`（默认 **500ms**）
stat 一次各插件入口产物的 `mtime/ctime/size`，一变就给 `clientModules.rebuilt(id)`，
经 `/plugins/events`（SSE）推一个 `rebuilt` 帧；浏览器侧作废旧模块、预取新脚本、
拆掉旧 fiber、清掉本插件拥有的 `<style>`，再用新产物重新挂载。

代价与失败策略：

- **插件内的 React 状态会重置**（面板会重新滑入一次）；会话 / 工作区 / 连接状态不受影响。
- 热替换**不回滚**：旧 fiber 拆掉之后如果 import 或激活失败，不会恢复上一版，
  失败会显示为页面内的同步错误 —— 去 `设置 → 插件 → 插件列表` 点重试即可。
- 只是「内容变了」才会触发：`mtime/ctime/size` 都不变就不会重建（不会凭空刷新）。

## 排错

- 入口没出现 → 先在侧栏里找 `最近会话` 那一行：它注册在 `sidebar.footer.action`，插件加载失败时整行都不会出现（控制台会有 `slots.register` 的报错）
- 展开后浮层不出现 → 看 `geometry` 是不是 `null`：`null` 表示量不到侧栏
  （`[class*="_sidebarCol"]` 宽度 < 80，比如侧栏正收起），或入口此时不可见
- 浮层位置不对 → 外壳侧栏列类名变了，改 `SIDEBAR_SEL` 的子串
- 浮层跑到左上角 / 不跟侧栏走 → 锚点没生效：看侧栏列元素上有没有内联 `anchor-name`（`ensureColumnAnchor` 写的那条），再确认 `CSS.supports("anchor-name: --x")` 为 true；否则它会自动退回「量坐标」路径
- `slots.register` 报 `slot "sidebar.footer.action" is not declared`
  → 侧栏外壳版本变了，用当前版本 `lib/client.js` 里声明的席位名替换
- 配色不对 → 面板只用 `--dsw-*` token，检查主题是否注入了这些变量
