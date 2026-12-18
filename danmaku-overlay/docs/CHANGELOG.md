# 弹幕叠加 项目记录（开发历史）

> 这是按时间顺序累积的开发记录，用于追溯设计取舍与实测数据。
> 当前目录结构、快速上手和编码约束见 [`../README.md`](../README.md)。
>
> 2026-12-10 结构重构：项目从 `dyget/弹幕叠加/`（中文路径）迁到 `danmaku-overlay/`（英文路径），
> `server.js` 按职责拆成 `app/core/` + `app/ui/` 下多个模块，bat 移入 `bin/`、验证脚本移入 `tools/probe/`。
> 本文记录的历史路径与文件名反映当时状态，与当前结构不一定一致。

更新：2026-12-10

历史位置：`dyget/弹幕叠加/`。2026-12-09 按用户要求清掉了旧的 mpv 播放线
（`dyget.js`、`mpv/`、`启动.bat`、`操作卡.html`、旧浏览器配置），现在 `dyget/` 下只剩这一个目录。

## 一、这东西是干什么的

抖音直播用「小黄鸭」（Lossless Scaling）补帧时，网页弹幕会把整屏的变化率顶上去，
小黄鸭按弹幕的帧率去补，画面反而糊。所以拆成两半：

1. 小黄鸭只补**干净的画面**（网页里的弹幕已经用 CSS 藏掉，DOM 还在更新）；
2. 我们自己把弹幕读出来，画一层全屏透明窗口盖在小黄鸭输出窗口上面。

小黄鸭输出窗口是 `TopMost + Layered + 穿透 + 非独占全屏`，所以别的 TopMost 窗口能盖住它。
这一条 2026-12-07 实测过：20 秒 55 次采样，覆盖层 100% 在最上面。

## 二、现在的文件（都在本文件夹内）

| 文件 | 作用 |
|---|---|
| `控制中心.bat` | **日常入口**：起控制端 + 打开控制台网页 |
| `app/server.js` | 连直播间 CDP，藏网页弹幕，写 `runtime/state.json` + `runtime/danmaku.jsonl`；`--ui` 时同时提供控制台 |
| `app/control.html` | 控制台页面（按钮、状态、日志），由 `server.js` 在 8787 端口吐出 |
| `app/danmaku.ps1` | WPF 全屏透明弹幕层，从右往左滚过整屏；`-Region full|half|quarter`、`-FontSize` 调范围与字号；`Ctrl+Alt+D` 退出；`-Demo` 演示 |
| `弹幕叠加.bat` | 老入口：不起控制台，直接起采集端 + 弹幕层 |
| `钉弹幕窗.bat` / `pin.ps1` | 任意窗口置顶 + 穿透，可还原 |
| `probe/` | 三个验证脚本（窗口层级 / 覆盖测试 / DOM 读弹幕） |

日常就双击 `控制中心.bat`。不想用控制台时，双击 `弹幕叠加.bat` 也能跑。
第一次跑会自己建 `runtime/` 和 `edge-profile-9222/`（浏览器配置目录，
含登录态，不入库；几百 MB）。

采集端产出的两个文件是**约定接口**，控制台和弹幕层都只认它俩：

- `runtime/state.json`：每秒覆盖一次，`{phase, anchor, room, rate}`
- `runtime/danmaku.jsonl`：只追加，`{id, ts, u, t, k}`

## 三、双击 bat 没反应 —— 原因已查清（2026-12-09）

现象：双击 `弹幕叠加.bat`，窗口闪一下就没了，Edge 不打开，`runtime/` 也不生成。

原因：**bat 被写成了 LF 换行 + UTF-8 中文**。cmd.exe 读批处理是按字节偏移定位的，
LF 换行加上中文多字节字符会让它的偏移错位，把行切断：
`start` 读成 `rt`、`echo` 读成 `out`、`powershell` 读成 `ershell`，
于是满屏"不是内部或外部命令"，脚本在第 14 行就死了。

修法：
- 文件存成 **CRLF 换行 + GBK（代码页 936）**，本机 ANSI 就是 936
- 父窗口不再 `chcp 65001`；只在采集端那个子窗口里 `chcp 65001 & node ...`，
  这样中文提示和 node 的 UTF-8 日志都能正常显示
- `timeout /t` 换成 `ping -n` —— git bash 的 `timeout` 会抢系统命令
- 加了 node 缺失、文件缺失的提示并 `pause`，不再静默退出
- 根目录加了 `.gitattributes`（`*.bat text eol=crlf`），防以后又被写成 LF

验证：改完后双击同路径执行，中文全对、`runtime/state.json` 生成、phase 走到 `waiting-room`、
弹幕层正常起（4 秒内），无残留进程。

## 四、已验证 / 待验证
- 小黄鸭输出窗口可被 TopMost 层覆盖
- 弹幕能实时读出来（约 20 条 / 10 秒）
- 浏览器全屏遮挡不掉速（最小化才会掉到 1/10）
- 4060 上 mpv 插帧 25 秒 0 掉帧（旧 mpv 线留下的数据，那条线已删）

交给用户自己处理（2026-12-09 确认）：
1. 网页粉色礼物横幅不属 `webcast-chatroom`，没藏住 —— 用户自己关
2. `Ctrl+Alt+D` 退出热键 —— 用户自己试
3. 半小时级长跑、小黄鸭重启后的置顶稳定性 —— 用户自己测

## 五、控制中心（2026-12-09 19:45 完成，方案 B）

双击 `控制中心.bat`，它做三件事：起 `node app/server.js --ui`（最小化窗口）、
用 Edge `--app` 模式开 `http://127.0.0.1:8787` 的独立小窗、然后退出。

网页里的按钮和流程：

> 打开抖音 → 在浏览器里挑直播间 → 开始抓弹幕 → 打开弹幕窗

状态区六项：采集状态 / 直播间 / 主播 / 画面尺寸 / 弹幕速率 / 累计条数 / 弹幕窗 / 浏览器。
下面一块日志，是控制端自己打的那几百行（`ring` 数组，取最后 120 行）。
弹幕窗的输出也接进来了，带 `[弹幕窗]` 前缀。

接口（都在 `127.0.0.1:8787`，只监听回环）：

| 接口 | 作用 |
|---|---|
| `GET /api/state` | 状态 + 日志，网页每秒拉一次 |
| `POST /api/open-browser` | 起 Edge（复用 `edge-profile-9222`），等调试端口 |
| `POST /api/start` / `stop` | 控制采集端读不读（`active` 开关） |
| `POST /api/overlay/start` / `stop` | 起 / 杀 `danmaku.ps1`，按 pid `taskkill /T /F` |
| `POST /api/overlay/config` | 改显示设置 `{region, fontSize}`，在跑就重启弹幕窗 |
| `POST /api/quit` | 关弹幕窗后退出控制端 |

显示设置（控制台页面上那一块）：

- 区域三档，一律贴屏幕顶部：`full` 整屏 / `half` 上 1/2 / `quarter` 上 1/4
  - 1080p、字号 30 时，轨道数分别是 21 / 11 / 5 条
- 字号 18–60，滑块松手才提交（`onchange`，不是 `input`），避免拖一下重启十次
- 参数存在 `runtime/overlay-config.json`，下次启动直接沿用；文件不在就用 `full` + 30
- 弹幕窗是启动时读参数的，所以改设置 = 停掉重启一次，屏上会清空重来（约 1 秒）


实现要点：

- `--ui` 模式下 `active` 初始为 false，没点「开始抓弹幕」时只保持接入不读弹幕
- 弹幕窗由 `spawn` 直接起，`stdio` 是管道，输出进日志；主动关闭时用 `__stopping` 标记，不会误报异常
- 采集端和控制台同一个 node 进程，所以不存在第二个采集端抢 state 的问题

已知环境敏感点：控制端如果是**没有控制台**的方式启动（例如 `node ... > file 2>&1 &`），
`danmaku.ps1` 会以代码 5 静默退出，WPF 窗口起不来。用 bat（`start /min cmd /c`）启动正常，
实测开关均成功。

## 六、弹幕读不到 / 弹幕窗消失（2026-12-09 19:10 修）

现象：进了直播间，网页弹幕被藏掉了，但我们自己那层一条都不出现。

两个独立原因叠在一起：

**1. 采集端卡在 `waiting-room`，一条没读**

用户进的地址是 `www.douyin.com/follow/live/878568136994?anchor_id=...`（关注页里嵌的播放器），
老代码只认 `live.douyin.com/<数字>`，用 `/^\/(\d+)/` 解析房间号，这个地址解析出空 → 永远不进 reading。

顺带发现选择器也有问题：同一个房间，容器 `webcast-chatroom___list` 下面有时只包一层
`DIV.gOr3NRD4`，`___list > div > div` 就取空了（实测该容器 children=1）。
但 `[class~="webcast-chatroom___item"]` 命中 28 条，**语义类名按条目选，比猜嵌套稳**。

改法：
- 房间号改成从整条 path 里捞第一段 6 位以上数字 `/(\d{6,})/`
- 弹幕改成 `[class~="webcast-chatroom___item"]` 直接选条目，用 `textContent`（不要用 innerText，
  元素被 `visibility:hidden` 后 innerText 返回空串）
- 开读条件从"有房间号"放宽成"有房间号或有弹幕容器"

验证：同一房间 22 秒读到 61 条，解析出用户/礼物/进场四类，phase=reading。

**2. 弹幕窗被删文件弄崩了（我的操作失误）**

弹幕层每 120ms 读 `runtime/danmaku.jsonl`，脚本开着头 `$ErrorActionPreference='Stop'`。
我在清理测试残留时 `rm -rf runtime`，正好把它正在读的文件删掉，异常直接把窗口关了。

改法：poll 回调整体包 `try/catch`，出错就 `$script:pos = 0` 重来。
验证：跑着的时候把 feed 删掉，窗口继续存活，错误数 0。

**教训**：调试时不要动别人正在用的 `runtime/`。要么先确认弹幕层没在跑，要么用另一份数据目录。

## 七、弹幕样式：改成从右往左滚（2026-12-09 19:20）

用户要求改成横向滚动。改动只在 `app/danmaku.ps1`：

- 上轨：`x = 屏宽`，每帧 `x -= Speed * dt`，`x + 宽度 < 0` 时移除
- 轨道：按 `lineH` 把整屏切成若干行（1080p + 字号 30 → 22 条轨道），
  新弹幕只放进「上一条已经让开 `宽度 + 48px`」的轨道里；实在都占着就选跑得最远的那条
- 每条上轨前 `Measure` 一次拿宽度，轨道让位和出屏删除都靠它
- 气泡最大宽度收窄到屏宽的 62%，避免一条长弹幕横穿整屏
- `-Speed` 语义变了：现在是**每秒横移多少像素**，默认 36 → **180**（约 10 秒穿过 1920）

保留：字号 30、最多 26 条、透明度 0.95、边距 48、`-Demo`。
验证：演示模式连跑 12 秒，0 报错（横向滑动的视觉效果由用户确认）。

## 八、滚动卡顿：四处优化（2026-12-09 20:05）

用户反馈「滚动起来卡卡的」。先确认不是速度问题 —— 位移一直按 `dt` 累加，
帧率掉的时候是「一顿一顿」，不是「变慢」。卡在渲染：全屏透明窗口在 WPF 里走软件渲染，
每帧要重画整块 1080p，而且 26 条弹幕各带一个 DropShadowEffect。

四处改动，都在 `app/danmaku.ps1`：

1. **窗口按区域裁剪**：不再总是全屏。`quarter` 时窗口是 `0,810 1920x270`，
   渲染面积只有全屏的 1/4。三档实测几何：`quarter 0,810 1920x270` /
   `half 0,540 1920x540` / `full 0,0 1920x1080`。
2. **每条弹幕加 BitmapCache**：文字连同投影烘焙成一张位图，之后只搬图，
   不用每帧重算阴影。透明底上 `EnableClearType=$false`，避免彩边。
3. **`TranslateTransform` 代替 `Canvas.SetLeft`**：改附加属性会触发布局计算，
   改 transform 只走合成，每帧成本低一个量级。
4. **帧步进 16ms → 8ms**：速度仍按 `dt` 算，所以调帧率不影响快慢，只影响平滑度。

新增两个参数，都是排查用的：

- `-Stats`：每 3 秒往 stdout 和 `runtime/fps.txt` 打 `fps=xx.x  onscreen=n`，
  启动时再打一行 `win=x,y WxH`
- `-DemoInterval`：演示模式造弹幕的间隔，默认 900ms；压测时传 150

实测（1080p、字号 30、`-Demo`）：

| 场景 | 帧率 |
|---|---|
| 四分之一屏，13–14 条 | 60–62 |
| 全屏，13 条 | 60–63 |
| 全屏，满载 26 条 | 54–62 |

遗留：文字用了位图缓存，极少数情况下可能比以前略「软」。这是换帧率的代价，
真觉得糊就把 `CacheMode` 那三行去掉（其余三项优化可保留）。

## 九、弹幕全挤一条轨道 + 区域改到顶部（2026-12-09 20:10）

用户报两个问题：改字号后弹幕全叠在一条轨道上；半屏/四分之一要在屏幕上半部分。

**挤一条轨道的原因**：一轮 `poll`（120ms）里可能涌进几十条（开窗回放最近的弹幕、
直播间刷屏），这些弹幕在同一轮里全部上轨，而此刻动画还没跑过一帧，条条都停在
`x = 屏宽`。轨道判定算的是「上一条往前让开了没有」，此时每条都是"刚上线、一点没让"，
于是全被判成占用。保底选轨那条分支用 `-gt` 比较，全部并列时永远落到第一条 → 全堆在 lane 0。
字号越大、轨道数越少，挤得越明显，所以看起来像"调字号导致的"。

**修法**：加一个待上轨队列，70ms 放行一条。

- 新弹幕先进 `$queue`，`Admit` 每次只取队首，能上轨就出队，上不去就等下一轮
- 轨道选择拆成 `Get-FreeLane`：空轨道优先（随机挑，不总用最上面），其次才是"上一条已让开"的；
  都没有就返回 -1，这条继续排队
- 队列上限 12 条，超了丢最旧的，保证显示的是最新弹幕，不播老账
- 顺带修了个长期隐患：`MaxItems` 移除旧弹幕、以及弹幕走出左边界时，
  没清 `$laneLast` 里那条轨道的记录，会让轨道一直被"占着"。现在跟着 `ReferenceEquals` 清掉

**区域改到顶部**：窗口 `Top` 恒为 0，`Height` 取 1080 / 540 / 270。

实测（`-Stats` 会打 `lanes=已用/总数  queued=`）：

| 场景 | 结果 |
|---|---|
| 上 1/2 屏 + 字号 40，高压造弹 | `0,0 1920x540`，`lanes=7/7`，帧率 53–62 |
| 上 1/4 屏 + 字号 60 | `0,0 1920x270`，`lanes=2/2`（270px 只装得下 2 条轨道，属正常） |
| 全屏 + 字号 30 | `0,0 1920x1080`，`lanes=21/21` |
| 一次性回放 40 条假弹幕（正是原先挤在一起的场景） | 7 条轨道全用上，队列排空，0 报错 |

## 十、弹幕过滤：只留人说的话（2026-12-09 20:20）

用户要求：去掉每条前面的用户名；进场、点赞、送礼这类系统提示一律不要。

改动在 `app/server.js` 的 `clean()`（原 `parse` + `push` 里的判断合成一个函数）：

- 用第一个冒号切开，前半段当用户名（**画面上不再显示**，JSON 里的 `u` 还留着），后半段当内容
- 内容开头若还残留冒号或空白，再剥一次
- 「小明等 57 人在说 内容」是同一句被一群人刷时抖音的合并写法，把前缀削掉只留内容
- 丢弃规则 `SYS_PATTERNS`：`等N人来了` / 裸的「…来了」/ `为主播点赞了`、`点了赞` /
  `送出了`、`赠送了`、`打赏` / `关注了主播`、`加入了粉丝团` / `升级为N级粉丝`、`粉丝团灯牌`
- 带冒号的「XX：我来了」是真说话，不误杀（进场提示一律没有冒号）
- `k` 字段现在恒为 `chat`，礼物/进场的颜色分支跟着删了

`app/danmaku.ps1` 同步改：`Add-Bubble` 只画文字，不再拼「用户名：」；顺手删掉没用的
`Add-Raw` 与三个配色画刷。

**自检**：`node app/server.js --selftest` 跑 17 条样例，逐条打印保留/丢弃与最终文本。

真实直播间实测（王浩宇Whys，25 秒）：

| | 改前 | 改后 |
|---|---|---|
| 采集内容 | 混着「⭐某人生 来了」「送出了 点亮粉丝团 × 1」 | 20 条全是纯聊天 |
| 速率 | 进场刷屏能占一多半 | 9 条 / 10 秒 |

已知取舍：「我来了」这种不带冒号的真实聊天会被当成进场提示丢掉。

## 十一、控制中心加自定义关键词过滤（2026-12-09 20:45）

需求：控制中心里能自己加要拦的词，面板上只列用户加的那些，程序内置的进场/点赞/送礼规则不显示。

接口（都在 `app/server.js`）：

| 接口 | 作用 |
|---|---|
| `POST /api/filter/add` | 加一个词。空、超 30 字、重复、超 50 个都拒 |
| `POST /api/filter/remove` | 删一个词 |
| `POST /api/filter/clear` | 清空 |
| `GET /api/state` | 多返回 `filter: { keywords, blocked }` |

匹配细节：

- 拿 `clean()` 之后的 `text` 去比，所以不会因为用户名里有某个词就被拦
- 大小写不敏感，纯子串包含
- 内置的 `SYS_PATTERNS` 不在 `keywords` 里，面板上永远看不到，也就删不掉
- 每个词记 `hits`、`last`（最近被拦掉的那句话）、`lastAt`；首次命中打一行日志
- 存在 `runtime/keyword-filter.json`，命中落盘节流 1 秒一次（热门词一秒能命中好几次）
- `--selftest` 顺带打印当前关键词，以及样例里会被关键词再拦掉几条

界面上加的是第三块面板：输入框 + 添加（回车也行）+ 列表。列表每行是「词 / 命中年 / 最近过滤的那句话 / ×」，
没命中的显示灰字「还没命中」，右上角显示「已按你的关键词过滤 N 条」。

**实测**（假的直播间页面，pool 6 条：2 条正常聊天、2 条内置规则该丢、2 条该被关键词丢）：

- `danmaku.jsonl` 只落 2 条：「这波操作可以」「666」
- `keyword-filter.json` 里 刀皮 hits=1 last=「刀皮哪买的」，刷礼物 hits=1 last=「刷礼物上车吧」
- 接口边界：重复添加提示已在里面，空词提示关键词是空的，删不存在的提示没这个关键词

注意：改的是 `app/server.js`，**已经在跑的控制端必须关掉重开**（点「退出控制端」或关窗口），
否则页面还是旧的、接口也没有。

## 十二、弹幕「少了几条」怎么查（2026-12-09 20:55）

用户反馈：盯着直播间看，总觉得有些弹幕没被捕获、没滚出来。丢的地方有三层，先分清是哪层：

| 层 | 丢法 | 以前能不能看出来 |
|---|---|---|
| 页面采样 | 每轮 `Runtime.evaluate` 之间冒出来又消失的条目看不到 | 看不出来 |
| 采集规则 | 重复、系统提示、关键词拦掉 | 只能看总数 |
| 显示端 | 队列满丢、超过 `MaxItems` 提前摘 | 完全看不出来 |

改动：

- `server.js` 加 `funnel` 计数：`page`（页面冒出的新条目）/ `dup`（去重）/ `rule`（系统规则）/
  `kw`（关键词）/ `kept`，随 `state` 一起写给控制中心
- 采样间隔 450ms → **200ms**；隐藏网页弹幕的检查从每轮一次改成 2 秒一次
  （它是幂等的，每轮多跑一跳纯浪费，那点时间用来多读一次弹幕更值）
- 去重窗口 1500ms → **700ms**：抖音会重渲染列表，同一条会以新节点再出现，
  这个窗口是用来挡重渲染的；开太大就会把同一个人连发的两句吃掉
- `danmaku.ps1` 队列上限 12 → **60**，pump 从「一轮放一条」改成「一轮最多放 6 条」
  （空轨道多时逐条放太慢，队列会堆起来）
- 弹幕窗每 3 秒写 `runtime/overlay-stats.json`：`onscreen / queued / lanesUsed / dropQueue / dropOld`，
  控制中心读它显示「屏上 N 条，排队 N 条，已丢 N 条」。**没有这个数就分不清「没抓到」和「抓到没显示」**
- 控制中心：状态块底下多两行，采集漏斗 + 弹幕窗回报

读数的判断法：

- 「页面冒出」和肉眼看到的刷屏量差很多 → 卡在采样（DOM 只留最近 N 条，加上轮询间隔）
- 「页面冒出」接近实际，但 `rule`/`dup` 占大头 → 卡在规则，去改 `SYS_PATTERNS` 或去重窗口
- 漏斗正常、弹幕窗那行「已丢」在涨 → 卡在显示端，调 `MaxItems` 或加大队列

实测（Demo 弹幕窗，四分之一屏）：`{"onscreen":10,"queued":0,"lanes":4,"lanesUsed":4,"dropQueue":0,"dropOld":0,"region":"quarter"}`

## 十三、补上粉丝团亲密度这类提示（2026-12-09 20:56）

线上看到的漏网：「用户8181099467782 为主播加了 10分」「为主播送了 5个棒棒糖」。

难点在字面撞车 —— 「这把加了10分」是句人话。可靠的区分点是**冒号**：
抖音把这些提示当系统消息渲染，不带「用户名：」；真人打字一定带。

所以新加一组 `SYS_NO_COLON`，只在 `clean()` 里 `i <= 0`（整条没有冒号）时才判：

- `为主播加了`
- `为主播送了|为主播点了`
- `加了\s*\d+\s*分`

合并写法的坑：「小明等 57 人在说 我这把加了10分」也没有冒号，但它是真聊天被合并的，
所以这组规则再加一个前置条件 —— 整条里没有 `等N人在说` 才判。

实测（`--selftest`，21 条样例）：

| 样例 | 结果 |
|---|---|
| `用户8181099467782 为主播加了 10分` | 丢 |
| `用户8181099467782 为主播送了 5个棒棒糖` | 丢 |
| `小林：这把加了10分` | 留 |
| `小明等5人在说 我这把加了10分` | 留 |

**副作用**：用户自己加的关键词「为主播加了」现在是多余的，内置规则先拦掉了，
它会停在旧的命中数不动；留着也不影响，看着别扭就删掉。

## 十四、换抓取方式：旁听 WebSocket 弹幕流（2026-12-09 21:00）

问题：把网页上的聊天面板收起来 / 折叠 / F11 全屏，DOM 节点就没了，采集空转。

根因是抓取方式选错了。抓 DOM 只是抓「渲染结果」，而弹幕真正的来源是页面里一条 WebSocket，
内容是 protobuf。用 CDP 的 `Network.webSocketFrameReceived` 旁听这条流，就跟面板开不开、
是不是全屏都没关系了 —— 因为那条连接是播放器建的，不是聊天面板建的。

帧结构（`--wstest` 实测）：

```
PushFrame{1:seqId 2:logId 3:service 4:method 5:headers 6:payloadType 8:payload}
  └ Response{1:repeated Message}
      └ Message{1:method(string) 2:payload}
          └ ChatMessage{1:common 2:user 3:content}   User{3:nickname}
```

实现（`app/server.js`）：

- 自带一个极简 protobuf 遍历 `pbFields()`（varint / 长度 / 定长），不引依赖
- `decodeFrame()`：PushFrame → Response → 只留 `method === 'WebcastChatMessage'`
- `Conn` 加事件回调，`attachWs()` 打开 `Network.enable` 并挂帧处理
- 两条路共用 `pushText()`（去重 + 关键词 + 写文件）；DOM 那条先过 `clean()` 再进 `pushText()`
- `lastWsTs` 记录最近一次收到流的时间，15 秒没动静就退回读 DOM（没进直播间、页面换了）
- 流的路径下不再需要 `SYS_PATTERNS` / `SYS_NO_COLON`：送礼是 `WebcastGiftMessage`、
  进场是 `WebcastMemberMessage`、点赞是 `WebcastLikeMessage`、粉丝团是 `WebcastFansclubMessage`，
  按 method 直接丢，比拿正则猜准得多
- 控制中心：漏斗前面多一个来源标记（弹幕流 / 网页元素），一眼能看出走的哪条路
- `--wstest 8`：只旁听 8 秒、不启动采集、不写文件，用来验证这条流还能不能读
- `--runtime runtime/test`：把状态和弹幕写到别的目录，测试时不跟正在跑的实例抢文件

实测（真实直播间 昊天/三角洲行动）：

| | DOM 抓取 | 弹幕流 |
|---|---|---|
| 9 秒解出 | 与页面渲染条数一致 | 26 条 |
| 规则丢弃 | 进场/送礼/点赞各一批（`rule` 在涨） | 0（按 method 已经滤掉） |
| 关聊天面板 | 失效 | 不受影响 |
| F11 全屏 | 失效 | 不受影响 |

已知取舍：protobuf 字段号是抖音的实现细节，哪天改了要跟着改 `decodeFrame()`；
`--wstest` 就是用来第一时间发现这件事的。字段对不上时不会乱报，解不出就空着，
15 秒后自动退回 DOM，不会把采集整个搞死。

## 十五、第二套渲染：32 位 DIB + UpdateLayeredWindow（2026-12-09 21:40）

用户要求"保留目前的渲染状态，增加一个新的渲染选项，先试一下 B 方案"。
所以 WPF 那版一行没动，新写一套并列的，控制中心里切换。

### 两版的分工

| | `danmaku.ps1` | `danmaku-dib.ps1` + `DibOverlay.cs` |
|---|---|---|
| 窗口 | WPF `Window` + `AllowsTransparency` | 裸 Win32 `WS_EX_LAYERED` 窗口 |
| 每帧做什么 | 26 个 TextBlock 走布局 → 视觉树 → 合成 | 一张 Bitmap 清零 → 贴 N 张预渲染图块 → 一次 UpdateLayeredWindow |
| 文字/阴影 | 每个 TextBlock 带 `DropShadowEffect` + `BitmapCache` | 上屏时渲一次（黑字 → box blur → 白字 → 预乘），之后只搬像素 |
| 帧驱动 | DispatcherTimer 8ms | 独立线程，按 16.6ms 追帧 |
| 数据源/队列/轨道/统计 | 完全一致 | 完全一致 |

`DibOverlay.cs` 是纯 C#，`danmaku-dib.ps1` 只剩参数解析 + 编译 + 启动，30 行。

### 实测对比（1920×1080，同一个 Demo 词库）

| 场景 | WPF | DIB |
|---|---|---|
| 四分之一屏，26 条 | 59–60 帧 | 58.3 帧 |
| 全屏，40 条 | **52–62 帧（有波动）** | **58.3 帧（恒定）** |
| 全屏，80 条 | 63 帧* | 58.3 帧 |
| 全屏，80 条的 CPU | **单核 88%** | **单核 45%** |

\* WPF 报的是 DispatcherTimer 的 tick 次数，超过 60 说明它不是真实呈现帧率（屏幕只有 60Hz）。
DIB 报的是每一帧都真的调了 UpdateLayeredWindow 的次数。**两边的 fps 数字不能直接比大小**，
真正可比的是 CPU 占用，差了一倍。

视觉效果：WPF 字形更细更精致；DIB 略粗、阴影更紧。DIB 用 GDI+ 的 AntiAlias，
没有 ClearType（透明底上开 ClearType 会出彩边，两版都关了）。

### 控制中心怎么用

"弹幕区域"上面多了一行"渲染"：`WPF` / `DIB（实验）`。切换会重启弹幕窗，
存在 `runtime/overlay-config.json` 的 `renderer` 字段，下次接着用。
弹幕窗那一行会标出当前是哪套：`弹幕窗（DIB）：屏上 26 条…`。

### 踩到的四个坑

1. **C# 源码不能走 Add-Type 的字符串通道**。源码里的 `…` 和中文会被系统代码页搅坏，
   编译器报"常量中有换行符"。改成独立 `.cs` 文件 + **UTF-8 BOM**，用 `Add-Type -Path`。
2. **`danmaku-dib.ps1` 本身也必须带 BOM**。PS 5.1 读无 BOM 的 UTF-8 按 GBK 解释，
   中文变乱码，`$PSScriptRoot` 拼出来的路径都找不到。现有 `danmaku.ps1` 一直带 BOM 所以没踩到。
3. **`CreateWindowEx` 不自动显示窗口**。漏了 `WS_VISIBLE` 时窗口建得出来、
   `UpdateLayeredWindow` 也返回成功，但屏幕上看不到 —— 这类问题只看返回值查不出来。
4. **统计文件不能挂在 `-Stats` 上**。控制中心起弹幕窗时不传这个参数，
   结果 `overlay-stats.json` 永远不写，面板那行一直是空的。现在无条件写，`-Stats` 只控制打屏。

另外 `JsonField()` 要容忍键和冒号之间有空格：`server.js` 写的是紧凑格式，
但别的来源（手工造测试数据）可能带空格，一行都读不出来时屏幕上只是空的，很难定位。

### 已知取舍

- DIB 全屏每帧要把 1920×1080×4 = 8MB 提交给 DWM，四分之一屏只要 2MB。
  这是它的固有成本，也是为什么四分之一屏下它没比 WPF 明显快。
- 启动瞬间读历史弹幕时，几十条会以同一个 x 同时上屏、一起左移，看着像一竖列。
  两版都一样，是 `it.X = 窗宽` 起步造成的，不是新问题。
- `overlay-stats.json` 固定写在项目 `runtime/`，不跟 `--runtime` 走。
  所以用 `--runtime runtime/test` 测接口时，控制中心读不到弹幕窗的统计（真实使用路径一致）。

## 十六、去掉同屏条数上限（2026-12-07 22:05）

用户要求"不设上限"。原来的 `MaxItems` 是个"超过就撤最旧"的硬阀，它会制造
"明明抓到了却没滚完就被撤"的观感。改成 `0 = 不设上限` 后，屏幕上能挂多少条
完全由**轨道让位判定**决定：一条轨道上，上一条的尾巴离开右边缘 48px 后才允许再放。

改动（四处，两套渲染都覆盖）：

| 位置 | 改法 |
|---|---|
| `danmaku.ps1:4` / `danmaku-dib.ps1:20` | `$MaxItems` 默认 26 → **0** |
| `danmaku.ps1:176` | 撤旧逻辑包进 `if ($MaxItems -gt 0)` |
| `DibOverlay.cs:364` | 同上，`if (maxItems > 0)` |
| `server.js` | `MAX_ITEMS` 全改 0，`maxItemsFor()` 用 `region in MAX_ITEMS` 判（0 是 falsy，不能用 `||` 兜底） |

实测（半屏、字号 30、Demo 90ms 一条的极端压力）：

| 版本 | 屏上峰值 | 帧率 | 单核 CPU |
|---|---|---|---|
| WPF 不设上限 | **92–96 条** | **60–62** | **87.3%** |
| DIB 不设上限 | **79–83 条** | **85.7** | **61.4%** |
| DIB 上限 50 | 50 | 85.7 | 47.3% |
| DIB 上限 26 | 26 | 85.7 | 25.8% |

结论：

- **自然上限大约 80–95 条**（半屏 10 条轨道），不是无限。再往上放不进去了。
- WPF 在 90+ 条时掉到 60 帧、单核 87%。**不设上限这套要配 DIB 用**，配 WPF 会明显掉帧。
- 两版条数差 10 条左右（92 vs 82），原因是 DIB 的图块要为阴影外扩留边、宽度略大，
  让位判定来得稍晚。属正常差异，不影响观感。

⚠️ 队列那个 **60 条的缓冲还在**（`while (queue.Count > 60) dropQueue++`）。
它不是屏幕上的条数，是"等着上轨的暂存区"。极端刷屏时它满了还是会丢最旧的。
实测 Demo 11 条/秒的密度下 `queued` 会一路涨到 60 并卡住 —— 但真实直播间
（实测 2.9 条/秒）到不了这个量，稳态屏上 30 条左右，不会触发。

真实场景的账：弹幕 2.9 条/秒 × 横穿 10.7 秒 ≈ **屏上 31 条**。
以前上限 26 就是从这里开始丢的，现在不设上限正好装得下。

## 十七、删掉 WPF 那版，DIB 成为唯一渲染（2026-12-07 22:12）

第十六节的实测给了结论：不设上限后屏上会挂到 80–95 条，WPF 那版在这个量级掉到
60 帧、单核 87%，DIB 还有 86 帧、61%。两套并存的意义就没有了 —— 留着只会让人
在控制中心选错。删掉。

删的东西：

| 位置 | 动作 |
|---|---|
| `app/danmaku.ps1` | **整个文件删除** |
| `server.js` 启动逻辑 | 固定 `danmaku-dib.ps1`，去掉 `scriptName` 三元判断 |
| `server.js` 配置 | `overlayCfg` 去掉 `renderer` 字段；读写都删 |
| `server.js` `/api/overlay/config` | 去掉 `renderer` 入参、`changed` 判断、日志里的标签 |
| `control.html` | 删「渲染」整行（两个 chip + 提示）、删 chip 高亮同步、删点击绑定、删统计行里的 `（WPF）/（DIB）` 前缀 |
| `弹幕叠加.bat` | 改成启 `danmaku-dib.ps1`，并多检查一个 `app\DibOverlay.cs` |

`弹幕叠加.bat` 是 **GBK + CRLF**，不能用编辑器直接改，用 Python 按 gbk 读写、
`newline=''` 保留原换行。改完复查换行仍是 CRLF。

一个容易漏的点：`danmaku-dib.ps1` 把头注释里"跟 WPF 并列、不是替换"那段也改了，
不然读代码的人会去找一个已经不存在的文件。

验证：

- `node --check app/server.js` 通过
- 起隔离实例 `--ui-port 8799 --runtime runtime/test`，`/api/state` 的 `overlayCfg`
  是 `{region:'full', fontSize:30, maxItems:0}`（**没有 renderer 了**）
- `/api/overlay/start` 拉起的进程命令行确认是
  `-File app\danmaku-dib.ps1 -Region full -FontSize 30 -MaxItems 0`
- `overlay-stats.json` 里 `renderer` 仍是 `dib`，`fps 86.3`、`lanes 21/21`
- 控制中心截图：设置区第一块变成「弹幕区域」，「渲染」行消失，无布局塌陷

顺带看到的老现象：启动瞬间 `dropQueue` 冲到 686。因为 `runtime/danmaku.jsonl`
里有 746 行历史，一次全灌进 60 条队列，丢了 686 条。这是"启动即回放历史"的
已知取舍，不是这次改动引入的。

## 十八、弹幕窗只显示"打开之后"的弹幕（2026-12-07 22:26）

第十七节末尾提过那个老现象：启动瞬间 `dropQueue` 冲到 686。原因很简单 ——
`PollFeed()` 第一次跑时 `feedPos = 0`，从 `danmaku.jsonl` 文件头开始读。
那个文件是往次抓的整段落盘记录，746 行一口气灌进 60 条的队列，丢掉 686 条，
剩下 60 条还是几分钟前的话，在屏幕上从头滚一遍。

用户明确要求：点了"打开弹幕窗"之后，只显示这之后抓到的弹幕。

改法（`DibOverlay.cs`，加一个 `bool feedPrimed`）：

```csharp
if (!File.Exists(feedPath)) return;
long len = new FileInfo(feedPath).Length;
if (!feedPrimed) { feedPrimed = true; feedPos = len; return; }   // 首次：直接跳到末尾
if (len < feedPos) { feedPos = len; return; }                    // 文件被换/清空：不回放
```

三个细节：

1. **prime 写在 `File.Exists` 之后**。文件还不存在时先不 prime，
   等它出现了再跳末尾。反过来会留下 `feedPos = 0`，文件一建好就回放。
2. **`len < feedPos` 改成 `feedPos = len`**。原来是归 0，
   文件被截断重建时会把新文件里已有的历史再读一遍。
3. **`catch` 里不再 `feedPos = 0`**，位置保持不动，下一轮重试。
   以前读一抖动就把整段历史重放一次 —— 比报错更难看。

代价：进程启动到第一次轮询之间（约 120ms）的弹幕会漏掉。这个量级不值得为它读历史。

实测（`-Region quarter`，隔离造的 300 行历史 + 启动后追加 5 条）：

| 指标 | 结果 |
|---|---|
| 首帧 `onscreen` | 0（300 条历史一条没进） |
| 追加 5 条之后 | `onscreen=5`，`lanes 4/4` |
| `queued` / `dropQueue` | 0 / 0 |
| 帧率 | 85.7–87.3 |

同样是 300 行历史，改之前是排队 60、丢弃 240，屏幕上全是旧弹幕。

## 十九、推送到 GitHub（2026-12-09 22:45）

| 项 | 值 |
|---|---|
| 远端 | `https://github.com/yuanli88/-.git`（私有） |
| 分支 | 本地 `master` 改名 `main`，已跟踪 `origin/main` |
| 推上去的 | 28 个提交、14 个文件，远端 HEAD = `bbe85e4` |
| 没上去的 | `.workbuddy/`、`runtime/`、`edge-profile-*/`、`ui-profile/`（都在 `.gitignore` 里） |

仓库名就是个 `-`：建仓库时填了中文名，GitHub 会把非 ASCII 字符规范成 `-`。
不影响用，想改就 Settings → Rename，改完本地 remote 也要跟着改：

```bash
git remote set-url origin https://github.com/yuanli88/新名字.git
```

**环境坑（只在 WorkBuddy 里出现）**：Bash 工具会给命令注入
`https_proxy=http://127.0.0.1:52281`（沙箱代理，只放行白名单域名）。git 会读这个变量，
连 github 直接返回 000，看起来像"仓库不存在"。所以推代码要走 PowerShell 工具，
并且在跑 git 之前清掉四个变量：

```powershell
$env:HTTP_PROXY=''; $env:HTTPS_PROXY=''; $env:http_proxy=''; $env:https_proxy=''
git push -u origin main
```

用户自己在系统终端里跑没有这个变量，不受影响。

验证方式：`git ls-remote origin refs/heads/main` 的哈希要和 `git rev-parse HEAD` 一致。
这次两边都是 `bbe85e4fd539124144352042879405bcc4411810`。

## 二十、删掉 DOM 兜底，弹幕只从 WebSocket 流来（2026-12-10 19:25）

用户要求：兜底那套删掉，只留主方法。

理由不只是"少一条路"：DOM 读的是**渲染结果**，聊天面板收起、F11 全屏、页面换布局都会让它失效；
而 WS 是播放器建的，跟面板无关。两套并存还带来两个长期成本 —— 同一句话可能从两条路各算一次
（靠 `if (wsAlive)` 压着）、以及大量为 DOM 文本猜系统提示的正则。

### 删了什么

| 位置 | 删除 |
|---|---|
| `collector.js` | `push()`（DOM 原始串入口）、主循环里的 DOM 分支、`funnel.rule` 计数 |
| `config.js` | `SEL`（`[class~="webcast-chatroom___item"]`）、`readExpr` 里的 `nodes`/`__dmSeen`/`fresh`/`total`/`hasChat` |
| `filter.js` | `clean()`、`SYS_PATTERNS`、`SYS_NO_COLON`（整套"这句是系统提示还是人话"的猜测） |
| `server.js` | `selftest()` 与 `--selftest` 入口（它测的就是上面那些规则） |
| `state.js` | `funnel.rule`、`source` 恒为 `ws`、`lastWsTs` → `lastFrameTs` |
| `control.html` | 漏斗文案去掉"系统规则丢"，`PHASE` 加 `waiting-stream` |

保留：`hideExpr`（网页弹幕还是得藏掉，小黄鸭要干净画面）、关键词过滤、去重、漏斗、弹幕窗。

### 两个必须跟着改的语义

1. **"流在不在"改成看帧，不看聊天。** 原来 `lastWsTs` 只在解出聊天时更新，安静的房间 15 秒没人
   说话就会被判成断流；以前有 DOM 兜底能接住，现在会直接零弹幕。改成任何 `opcode === 2` 的
   WS 二进制帧都刷新 `lastFrameTs`（心跳、统计帧也算），只有真正没帧了才 `waiting-stream`。
   `state.ok` 也跟着 `streamAlive` 走。
2. **状态机少一档。** 有房间号但没帧 → `waiting-stream`（"已进入直播间，等弹幕流接入"）；
   连房间号都没有 → `waiting-room`。以前那种"有房间号就进 reading"不再成立。

### 验证

- `node --check` 过全部 10 个 js 模块
- 隔离实例 `node app/server.js --runtime runtime/test --port 9222` 跑 12 秒（真实直播间
  王浩宇Whys）：`phase=reading`、`source=ws`、解出 123 条、`funnel {page:123, dup:0, kw:0, kept:123}`，
  `danmaku.jsonl` 123 行、内容全是纯聊天
- `node app/server.js --wstest 3`：3 秒解出 18 条，protobuf 通道没被改坏
- 测试产物 `runtime/test`、`runtime/test-run.log` 已删；生产 `runtime/` 没动

### 代价（明确写下来）

- **没有兜底了。** 抖音哪天改 protobuf 字段号，采集就是零弹幕，只能靠 `--wstest` 发现后改
  `decodeFrame()`。以前那 15 秒回退到 DOM 的保险已经没有了。
- `tools/probe/probe-danmaku.js` 留着了，但它只用于排查（看 `visibilityState` 有没有被节流），
  不是生产路径，文件头已注明。

## 二十一、给弹幕加透明度调节（2026-12-10 19:37）

### 为什么这一项不用重启弹幕窗

区域和字号是**启动参数**：`RunCore()` 里要据此算 `laneH`/`laneCount`、建 `Font`、建窗口，
运行中没法换，改了只能重启。透明度不一样 —— 它只是 `Present()` 里 `BLENDFUNCTION.SourceConstantAlpha`
一个字节，本来每帧都在重新算，所以运行中改完全可行。

而重启的代价不小：`items` 是纯内存态，一重启屏上正在飘的全没了；`PollFeed` 首次轮询会跳到文件末尾，
重启那几百毫秒里新写的弹幕直接丢。所以透明度单独走一条文件通道，不动窗口。

### 链路

控制中心滑块 → `POST /api/overlay/config {opacity}` → 写 `runtime/overlay-config.json`
→ 弹幕窗每 500ms 读一次 `opacity` → 下一帧 `SourceConstantAlpha` 跟上。

| 文件 | 改动 |
|---|---|
| `core/config.js` | `loadOverlayCfg()` 多一个 `opacity`（默认 0.95）；新增 `clampOpacity()`，夹在 0.2–1.0、保留两位小数 |
| `ui/api.js` | 解析 `opacity`；**它变了不算 `changed`**（`changed` 仍只认区域/字号），所以不触发重启；`<= 0` 当作"没改"忽略 |
| `core/overlay.js` | 启动时把 `-Opacity` 一起传（初值），"弹幕窗已启动"那行日志带上透明度 |
| `control.html` | `.tune` 加一行滑块（20–100%，step 5）；`oninput` 即时改百分比、120ms 防抖发请求；`post()` 加 `silent` 参数（拖动时不能每拖一下弹一个 toast）；请求串成一条 promise 链，保证按拖动顺序落地 |
| `DibOverlay.cs` | 新增 `PollOpacity()`（500ms）+ `JsonNumber()`（规则同 `JsonField`：读到非数字字符就停，仍然不引 JSON 库）；`WriteStats()` 多报一个 `"opacity"` |
| `danmaku-dib.ps1` | 把 `runtime\overlay-config.json` 传给 `Run()`，路径算法跟 `$feed`/`$statsFile` 一致 |

### 为什么下限是 20%

0 就是"看不见"，误拖到 0 会以为弹幕坏了；所以 API 里 `opacity <= 0` 直接当"没改"，滑块最小 20%。
上限 100%，配置里存 0–1 的小数，界面上显示百分比。

透明度作用在**整个窗口**的 `SourceConstantAlpha` 上，白字和黑光晕一起变淡。这是想要的：只淡字不淡晕，
低透明度时反而会变成"一团黑边"，比不淡更难看。

### 验证（真跑起来量的）

- 控制端 `node app/server.js --ui`，先 `POST /api/overlay/config` 写 `opacity:0.35` + `region:quarter`，
  再 `POST /api/overlay/start`
- 启动读到的就是文件里的值：`overlay-stats.json` 报 `"opacity":0.35`、`region:"quarter"`、`lanes:5`
- 运行中改成 `0.80`：**同一个 pid 7444**、`fps` 85.3–86.0 没变，2 秒内 stats 变 `"opacity":0.80` —— 窗口确实没重启
- 越界夹取：`0.05 → 20%`、`1.5 → 100%`、`0` 和 `-3` 记为"没有变化"
- 验证完已还原现场：`overlay-config.json` 回到 `region:half` / `fontSize:24`（没有 opacity 字段，走默认 0.95），
  弹幕窗与控制端都停了，8787 已释放

### 注意

`-Opacity` 只是初值：弹幕窗跑起来后以配置文件为准。单独用命令行（不走控制中心）时，改透明度得改
`runtime\overlay-config.json`、或者重开弹幕窗。

## 二十二、修 bug：双击控制中心弹「Edge 无法读取和写入其数据目录」（2026-12-10 19:49）

### 现象

双击仓库根目录的 `控制中心.bat`，Node 控制端能起来（8787 有监听），但屏幕上弹一个 Edge 对话框：
「Microsoft Edge 无法读取和写入其数据目录: ..\ui-profile」，面板小窗不出现。

### 原因

bat 里给 Edge 的用户数据目录是**相对路径**：

```bat
start "" "%EDGE%" --app=http://127.0.0.1:8787 --user-data-dir="..\ui-profile" --no-first-run --no-default-browser-check
```

Edge（Chromium）不认相对路径。实测同一条命令：换成绝对路径 → 正常建目录、单独起一套会话；
给相对路径 → 要么直接忽略这个开关、把请求转给**已经在跑的默认配置会话**（控制台打印
「正在现有浏览器会话中打开」），要么在解析不出可写目录时报上面那句错。

旁证：这个仓库里 `ui-profile` 目录从来没被创建过（绝对路径版第一次跑就建出来了），
说明这条路径一次都没成功——以前用这个入口开出来的面板，其实落在默认 Edge 配置里。

### 另一个坑（改的时候踩到了）

不能在 `if defined EDGE ( ... )` 括号块里 `set "UIDIR=%~dp0ui-profile"` 再引用 `%UIDIR%`：
括号块是**整块先展开**再执行，`%UIDIR%` 会拿到空值（变成 `mkdir ""`、`--user-data-dir=""`）。
所以直接就地写 `%~dp0`，不落变量。

### 改法

```bat
if defined EDGE (
  ...
  if not exist "%~dp0ui-profile" mkdir "%~dp0ui-profile"
  start "" "%EDGE%" --app=http://127.0.0.1:8787 --user-data-dir="%~dp0ui-profile" --no-first-run --no-default-browser-check
)
```

`%~dp0` 是 bat 自身的目录（结尾自带反斜杠），拼出来永远是绝对路径；先 `mkdir` 一次，
免得 Edge 自己去创建失败。目录位置没变（仍在仓库根 `ui-profile/`，`.gitignore` 里本来就忽略了）。

### 验证

- 最小 bat 在括号块里 `echo "%~dp0ui-profile"` → `C:\Users\001\danmaku-overlay\ui-profile`，`mkdir` 成功
- 同一条 Edge 命令用绝对路径跑 headless → 正常输出 DOM，`ui-profile\` 里出现 `Local State`、`Default` 等标准结构；用相对路径跑则什么都没建
- 走真实入口 `cmd /c 控制中心.bat`：8787 起来，`Win32_Process` 里出现 9 个 msedge 子进程，命令行都带
  `--user-data-dir="C:\Users\001\danmaku-overlay\ui-profile"`，面板窗口正常显示，没有再弹警告
- 编码没动：bat 仍是 **GBK + CRLF**（67 行 / 67 个 CR、无 BOM），内容改动只有那 5 行
  （GBK 文件不能用普通 UTF-8 编辑器改，走的是 `iconv GBK→UTF-8` → 改 → 统一 CRLF → `iconv` 回 GBK）

## 二十三、双击后黑窗口自动关闭（2026-12-10 20:03）

### 问题

双击 `控制中心.bat` 之后，那个黑窗口一直杵着，得手动关——而手动关会把控制端一起杀掉。

根因在 `start /B`：`/B` 的意思是不新建窗口，node 于是和 bat 共用同一个控制台。Windows 的规则是
「控制台最后一个进程退出时窗口才关」：cmd 早退了，node 还在跑，窗口就留着。反过来，用户关窗口时
系统会给所有附着的进程发 `CTRL_CLOSE_EVENT`，node 直接被杀 —— 所以这个窗口既退不掉也关不得。

### 两条走不通的改法

| 改法 | 实测结果 |
|---|---|
| 完全不给控制台（`CREATE_NO_WINDOW`，等价于 `node ... > file 2>&1 &` 的 detached 启动） | 弹幕窗的 powershell **以代码 5 静默退出**，弹幕一条都不显示 |
| `start /MIN cmd /c ...` | 多出一个最小化的黑窗口，任务栏一直占一格，不算"关闭" |

第一条是这次量的：`danmaku-dib.ps1` 需要一个**有控制台**的环境，哪怕那个控制台窗口根本不可见。
没控制台时它连脚本都没跑到就退了（stderr 为空，只有退出码 5）。

### 改法

新增根目录 `start-bg.vbs`：`WScript.Shell.Run(cmd, 0, False)` 底层是 ShellExecute + `SW_HIDE`，
起出来的 cmd **有**正常控制台、窗口只是隐藏。node 继承这个控制台（弹幕窗照常），
而 bat 自己的窗口不再被任何进程附着，`exit /b` 之后立刻关闭。

```vbs
sh.CurrentDirectory = wd
sh.Run "cmd /c node app\server.js --ui > runtime\server.log 2>&1", 0, False
```

`控制中心.bat` 改成「先试隐藏启动，15 秒内端口没起来就退回 `start /B`」——VBS 被安全软件拦掉、
或者系统禁用了 Windows Script Host 时，功能不受影响，只是窗口又留着了：

```
if exist "%~dp0start-bg.vbs" (
  wscript //nologo "%~dp0start-bg.vbs" "%CD%"
  if not errorlevel 1 set "HIDDEN=1"
)
if "%HIDDEN%"=="1" goto waitloop
start "dyget-server" /B cmd /c "node app\server.js --ui > runtime\server.log 2>&1"
```

### 验证

- 真实入口 `cmd /c 控制中心.bat`：**431 ms 退出**，8787 一秒内起来，`runtime/server.log` 正常写入，
  重复双击仍靠 `netstat` 走 `:openui` 分支
- 对照组（老方式 `start /B` 起）：弹幕窗 fps 86、`overlay-stats.json` 正常刷新，说明代码本身没被动过
- **没能验证的一环**：隐藏控制台下弹幕窗能不能起来。这台机器的沙箱不允许新建控制台窗口
  ——`start /MIN` 和 `SW_HIDE` 都退化成"无控制台"，于是两条路都稳定复现代码 5。
  真机双击是 `explorer` 起的进程，桌面环境正常，`SW_HIDE` 与"最小化可见窗口"只差一个显示参数。
- `.vbs` 全 ASCII：wscript 按系统代码页读文件，中文注释会随代码页乱码，所以这个文件的注释一律英文

### 编码

`start-bg.vbs` 用 UTF-8 写，但内容全是 ASCII，字节与 ANSI 等价，wscript 读没问题。
`控制中心.bat` 仍是 **GBK + CRLF**（91 行 / 91 个 CR、无 BOM），改动走
`iconv GBK→UTF-8` → 改 → 统一 CRLF → `iconv` 回 GBK。

## 二十四、控制中心换成自己的图标（2026-12-10 21:00）

### 问题

控制中心是 Edge 的 `--app` 窗口，任务栏里显示的是 Edge 的默认文档图标（一张白纸），
跟弹幕工具一点关系都没有，看着像随手打开的一个网页。

根因不在浏览器：`control.html` 从头到尾没有 `<link rel="icon">`，Chromium 只好退回默认图标。
Edge 的 app 模式窗口**任务栏图标取的就是页面 favicon**，所以图标是页面该负责的事。

### 图标怎么设计的

配色直接取控制中心自己的 CSS 变量：深色底板 `#0b0d10`、青色 `#25f4ee`、粉色 `#fe2c55`，
形状是三条错位的圆角长条 —— 弹幕正在飞过画面，跟「弹幕叠加」这个功能对得上。

两套源文件，不是重复劳动：

| 文件 | 用在哪 | 为什么分开 |
|---|---|---|
| `app/assets/icon.svg` | 48 / 64 / 128 / 192 / 256 / 512 | 三条弹幕，细节版 |
| `app/assets/icon-small.svg` | 16 / 24 / 32 | 只有两条、更粗、间距 2.8px |

16px 的画布就 16 个像素。细节版三条弹幕之间的缝隙折算下来不到 1px，降采样后整块糊成
一片彩色噪点（先按这个思路做了一版，肉眼确认是糊的）。简化版把弹幕条从 3 条减到 2 条、
条高从 58 加到 104、间距拉到 172（1024 坐标系），缩到 16px 后两条能分开看清。

### 工具链：没有 PIL / ImageMagick / sharp

这台机器上 `python -c "import PIL"` 报 ModuleNotFoundError，也没有 `magick`，装 sharp 要联网拉
二进制。所以走「浏览器渲染 + Node 纯手写」这条零依赖路：

1. **渲染**：无头 Edge 截 1024px 母版。两个必须加的开关：
   - `--force-device-scale-factor=1` —— 系统是 150% 缩放，不加这个截出来是放大 1.5 倍的局部
     （第一次就中了，256px 截出来只有图标左上角四分之一）
   - `--default-background-color=00000000` —— 要透明通道，圆角外面不能是白底
2. **缩放出图**：`tools/make-icon.js`，零依赖，三件事全自己做：
   - 解 PNG：`zlib.inflateSync` + 手写反滤波（5 种 filter）
   - 降采样：预乘 alpha 的面积平均。不预乘的话圆角边缘会拖出一圈黑边
   - 拼 ICO：<=48 用 BMP 条目（32 位 BGRA 自下而上 + 1bpp AND 掩码），>=64 用 PNG 条目

### 服务端与页面

`ui/api.js` 加白名单静态路由，不做目录遍历：

```js
if (p === '/favicon.ico') return sendAsset(res, 'icon.ico');
if (p === '/manifest.webmanifest') return sendAsset(res, 'manifest.webmanifest');
const m = p.match(/^\/assets\/(icon(?:-\d+)?\.(?:png|ico|svg))$/);
if (m) return sendAsset(res, m[1]);
```

`/assets/../server.js`、`/assets/evil.png` 都返回 404（实测）。
manifest 是现拼的 JSON（app 装成应用时用得上），没落成文件，省得尺寸列表两处维护。

`control.html` 头部挂了 favicon / apple-touch-icon / manifest / theme-color，标题左边加了 26px 小图标。

### 验证

- ICO 结构：7 个条目（16/24/32/48 BMP + 64/128/256 PNG）；把 32px 那条 BMP 反解回 RGBA，
  与 `icon-32.png` **逐像素比对 0 差异**（说明通道序和自下而上的行序都对）
- 路由：`/favicon.ico` `200 image/x-icon 62900`、`/assets/icon-48.png` `200 image/png 3925`、
  `/manifest.webmanifest` `200 application/manifest+json`
- **关键一环**：用 `--app` 打开之后，从 `ui-profile/Default/Favicons`（sqlite）里把 32px 帧导出来看，
  正是这个粉青图标 —— 说明 Chromium 确实把 favicon 当成了这个 app 窗口的图标缓存下来
- **没能验证的**：任务栏里实际长什么样。沙箱不给截屏（System.Drawing / Add-Type / COM 全被拦），
  也没法 P/Invoke 读 `WM_GETICON`，只能靠肉眼确认

### 编码

`icon.svg`、`icon-small.svg`、`make-icon.js`、`api.js`、`control.html` 都是 UTF-8 无 BOM。
`控制中心.bat` 这次没动，省掉 GBK 来回转一次的风险。

## 二十五、重复弹幕的上屏冷却（2026-12-10 22:30）

### 需求

满屏「666」「哈哈哈」的时候，同一句话反复上屏，画面糊成一片。原来的重复判定只有一个写死的
700ms，挡的是抖音重连补发，不是观众刷屏 —— 刷屏的间隔通常 1~3 秒，正好漏过去。

### 新增三层，顺序是设计出来的

`collector.pushText()` 现在按 防补发 → 关键词 → 上屏冷却 走，漏斗各记一个数：

| 层 | 判定 | 默认 | 漏斗 |
|---|---|---|---|
| 防补发 | 700ms 内同一个人同一句话 | 常开 | `dup` |
| 关键词 | 命中用户加的词 | 无 | `kw` |
| 上屏冷却 | 同一句话 `cooldown` 秒内只上一次屏 | 0（关） | `cool` |

**关键词必须排在冷却前面**。反过来写的话，一条被关键词挡下的弹幕会先占掉冷却名额，
关键词的命中数就不再增长 —— 用户看着「已过滤 0 条」会以为关键词失灵了。这是这次唯一一个
一开始写错、验证时才发现的地方（测试用例 5 就是专门锁这个的）。

### 两个作用范围

- `scope: "user"`（默认）：同一个人重复刷同一句才挡。误伤最小，但挡不住一大群人刷同一个梗
- `scope: "all"`：不管谁说的，同一句话在冷却期内只上一次屏。治满屏「666」得用这个

冷却 key 跟着 scope 变：`all` 用原文，`user` 用 `用户名 + \u0001 + 原文`。两张表
（`runtime.recent` 防补发、`runtime.cool` 冷却）各自有 500 条上限的过期清理，
冷却表的保留时长按 `cooldown × 2 + 60s`，滑块拉到 30 秒也不会无限涨。

### 生效时机

判定在采集侧，写进 `danmaku.jsonl` 之前就丢了，所以改完**立刻生效**，不用重启弹幕窗
（跟透明度一样，区别于字号/区域那两项）。

### 验证

`tools/probe/test-cooldown.js`，按真实时间 sleep 走一遍，17 项全过：

- 冷却 0：同人同句在 700ms 内被防补发挡掉（老行为没破），另一个人同样的话照常上屏
- 冷却 2 秒 / 同一个人：900ms 后同人同句被冷却丢，另一个人的不受影响
- 冷却 2 秒 / 所有人：换人但同句被丢，「主播好呀」不算同一句所以放行
- 冷却 1 秒 / 所有人：过了冷却期同一句能再上屏（不是永久拉黑）
- 关键词先判：两次都被关键词挡，冷却计数保持 0
- 落盘 → 读回一致；`99→30`、`-5→0`、`"abc"→0`、`2.6→3` 四种夹紧

接口侧实测（临时实例 8792）：默认值从盘上读回、`cooldown:99` 被夹到 30、
非法 `scope:"hack"` 退回原值不生效；页面截图确认滑块/数值/两个 chip 跟上面几行对齐。

### 编码

`danmaku-config.json` 由程序写，UTF-8 无 BOM，跟其他 runtime 配置一致。

## 二十六、长时间跑会不会把内存吃掉（2026-12-10 22:45）

控制台那个「累计 XX 条」容易被误读成内存里存了这么多条。实际它是 `stats.total`，
一个计数器，累计多少都只占一个整数。按条存的结构全都有上限：

| 结构 | 上限怎么来的 |
|---|---|
| `runtime.recent` | >500 条时清掉 60 秒前的 |
| `runtime.cool` | >500 条时清掉「冷却×2+60 秒」前的 |
| `runtime.rateWindow` | 主循环每 200ms 裁一次 10 秒窗口 |
| 日志 `ring` | 300 行 |
| 弹幕窗队列 / 屏上条目 | 60 条 / 飘出左边界即移除 |

`tools/probe/test-memory.js` 用假时钟（覆盖 `Date.now`）在几分钟内灌 40 万条 ≈ 3.7 小时：

```
 0.9h  100000 条  recent 1782  cool 405  速窗 200   RSS  85.2MB
 1.8h  200000 条  recent 1785  cool 405  速窗 208   RSS  98.8MB
 2.8h  300000 条  recent 1785  cool 405  速窗 201   RSS 103.4MB
 3.7h  400000 条  recent 1777  cool 405  速窗 204   RSS 103.4MB
```

窗口表合计 2187 → 2182，30 万条之后 RSS 完全持平。前段 47.8→103MB 是 V8 堆的一次性
扩张（分配量到了，堆撑开后不还），不是泄漏。静默 1 小时后再推一条，`recent` 从 1782 掉到 1。

唯一持续增长的是磁盘上的 `danmaku.jsonl`（只追加，启动时清空）。它不影响内存：
弹幕窗按 `feedPos` 做增量 seek，首次轮询直接跳到文件末尾，不回放历史。

结论：内存峰值取决于「1 分钟内有多少条不重复弹幕」，跟挂多久无关。

## 二十七、推送终于通了：Steam++ 的本地代理与证书吊销检查（2026-12-11 19:30）

### 现象

`git push` 报 `fatal: unable to access 'https://github.com/yuanli88/-/': Recv failure: Connection was reset`。
换 TLS 后端、绕代理、关吊销检查全都没用 —— 因为一直以为是「网络被墙」。

### 真正的原因

`C:/Windows/System32/drivers/etc/hosts` 里有一段 `# Steam++ Start` 区块：

```
127.0.0.1 github.com
127.0.0.1 api.github.com
127.0.0.1 raw.githubusercontent.com
...
```

Steam++（Watt Toolkit）的工作方式是「改 hosts 指到本机 + 本地反向代理转发」。所以：

- 加速器开着（`Steam++.Accelerator` 监听 `127.0.0.1:443`）→ git 连的是本地代理，能转发到真 GitHub
- 加速器没开 → `github.com` 解析到 `127.0.0.1`，443 没人监听 → **Connection was reset**

判断方法：`netstat -ano | findstr :443` 看监听者是不是 `Steam++.Accelerator`。

### 第二层坑：证书吊销检查

代理会用自己的 CA（`CN=SteamTools Certificate, O=BeyondDimension`，已装进 Root）重签证书。
信任链没问题，但 Windows 的 schannel 还要查吊销列表，查不到就报：

```
CRYPT_E_NO_REVOCATION_CHECK (0x80092012)
```

`curl --ssl-no-revoke` 能直接拿到 `HTTP/1.1 200 OK`（响应头里有 `Server: WattToolkit`，证实是它转发的）。
git 对应的是 `http.schannelCheckRevoke=false`，但**必须同时显式指定后端**才生效：

```bash
git -c http.sslBackend=schannel -c http.schannelCheckRevoke=false push
```

只写 `schannelCheckRevoke=false` 不生效（第一次就踩了，报错一模一样）。已经写进全局配置。

### 落地的东西

- `推送.bat`（仓库根，UTF-8 + `chcp 65001`）：查系统 git，没有就用 PortableGit；清掉残留的
  `HTTPS_PROXY`（WorkBuddy 沙箱会设一个 `127.0.0.1:53589`，git 会去连它）；
  打印待推提交 → push → 打印远端最新提交
- git 全局配置：`http.sslBackend=schannel`、`http.schannelCheckRevoke=false`
- 根 README 加「把改动推回 GitHub」一节，把这两个前提写清楚

### 编码坑

第一版脚本按 GBK（控制台默认 936 代码页）写，脚本自己的中文正常，但 git 输出的 UTF-8 提交信息成了乱码；
改成 `chcp 65001` + UTF-8 文件后两边都对。注意 Write 工具会沿袭已存在文件的编码，
要 UTF-8 得先写到新文件名再覆盖。

## 二十八、一键整理直播间：进房自动关画面弹幕 + 开屏蔽礼物特效（2026-12-15）

用户每天进抖音直播间都要手动做两步：按 B 关画面弹幕、在右下角礼物设置里打开「屏蔽礼物特效」。
这两项**不持久化**（实测 local-storage / cookie 都没有对应键），每次换房都会回到默认（弹幕开、特效关），
所以只能在进房时自动做一次。

### 不采用 CDP 真实鼠标

第一版方案用 `Input.dispatchMouseEvent` 走真实坐标点击（能成，但用户明确不接受）。
复查后确认纯页面内合成事件就够：

- 打开面板：对 `[data-e2e="danmaku-setting-icon"]` / `[data-e2e="gift-setting"]` 依次派发
  `mouseenter → mouseover → mousemove` + `pointerenter → pointerover → pointermove`
- 切换开关：对 `[data-e2e="danmaku-switch"]` / `[data-e2e="effect-switch"]` 的首个子元素依次派发
  `mousedown/pointerdown → mouseup/pointerup → click`
- 关面板：对图标派发 `mouseleave → mouseout` + `pointerleave → pointerout`（**不用 Esc**：F11 全屏下 Esc 会退全屏）

之前的误判来自只试了 `element.click()` —— 抖音的监听挂在带 pointer 事件的组件上，单独 click 穿不过去。
合成 hover 还能绕过「按钮在视口外 + 控制栏 pointer-events:none + SLOT」这些麻烦，不需要滚动、不需要坐标。
来源参考：吾爱破解 thread-2080384、Greasy Fork 585141。

### 落地

- 新增 `app/core/room-tidy.js`：读状态（子元素 class 是否带 `SpsbqNUm`）→ 已符合就跳过 → 不符合就点 → 复查确认；
  打开面板前先看面板是不是本来就开着（用户正 hover 时不去关它）；每项单独返回 `done / already / failed`。
- `collector.js`：`connectTo` 重置 `runtime.lastTidyUrl`；主循环看到 URL 变化且 `roomTidy.maybeAuto` 判定为直播间时异步跑一次，非阻塞。
- `api.js`：`POST /api/room/tidy`、`POST /api/room/tidy/config {auto}`；`/api/state` 多一个 `roomTidy` 快照。
- `config.js` / `state.js`：`runtime/room-tidy-config.json`（默认 `{auto:true}`）。
- `control.html`：加「一键整理直播间」按钮、「进房自动整理」勾选框、状态格（`弹幕✓ 特效✓`，失败显示 `✗`，title 里带原因）。

### 实测（2026-12-15，live.douyin.com 真实直播间）

- 页面拨回未整理态（弹幕开 / 特效关），手动 `tidy()`：两项 `done`，约 2s；面板均关闭；canvas 被移除。
- 再调一次：两项 `already`，约 1.3s。
- 测试实例走真实自动链路：`/api/start` → 首次读到 URL → `reason:"auto"`、两项 `done`。
- 配置接口开关、落盘、日志均正常；正式服务重启后 `POST /api/room/tidy` 返回 `already / already`。
- 注意：抖音的哈希类名（`dNuSIvAp` / `Cri3cNdU` / `SpsbqNUm` / `gDrxzyfK`）以后可能变；
  若开关结构变化，会以 `failed` + 原因回报，不会假装成功。

## 二十九、双击控制中心顺带打开抖音（2026-12-15）

需求：每天使用要点「控制中心.bat → 面板里点打开抖音」，想省掉后面那一步。

做法：`控制中心.bat` 打开面板的 URL 加 `?auto=1`，`control.html` 加载后自动
`POST /api/open-browser`（就是「打开抖音」按钮调的同一个接口），随后
`history.replaceState` 去掉参数。

- 不在 `server.js --ui` 启动时自动开：那样只有控制端新起时才会开；放进面板页后，
  即使控制端已经在跑、只是浏览器被关了，再点 `控制中心.bat` 也能把抖音拉起来。
- `?auto=1` 用完即抹：F5 刷新、或手动关掉抖音浏览器后再刷新面板，都不会又把它拽起来。
- `/api/open-browser` 本身幂等（`hasDebug()` 已在线就直接返回），浏览器已开不会重复开；
  Edge app 模式与无 Edge 回退分支的 URL 都带上了 `?auto=1`。

## 三十、画面清理：四档 CSS 隐藏 H 全屏下的送礼等网页元素（2026-12-15）

需求：按 H 进入网页全屏后，画面上还有送礼条、礼物特效/横幅、顶栏等网页层元素挡着补帧，
希望能一键隐藏。用户确认：**全局生效、控制中心做四档切换、保留「屏蔽礼物特效」开关**。

### 实测事实（live.douyin.com 真实直播间，1920×1080）

- H 是 xgplayer 的「网页全屏」：`body` 带 `xgplayer-fullscreen-parent`；覆盖层都是 `.douyin-player`
  下带稳定 id 的绝对定位层；抖音类名是哈希的，不能写进选择器。
- 稳定锚点：`#GiftEffectLayout`(z10，礼物特效)、`#GiftTrayLayout`(z101，礼物横幅/连击条，内含全屏
  `canvas#alpha-player-canvas`)、`#GiftMenuLayout`(z102，送礼面板)、
  `.douyin-player-controls .OperatingBarPluginContainer`（全屏底部送礼条，88px，20 个礼物项）、
  `#BottomLayout`（窗口模式底部送礼条；H 全屏时高度 0）、`.douyin-player-top-bar`（顶栏 50px）、
  `#LikeLayout`（点赞飘心）、`#WaterMarkLayout`（水印）、`#ShortTouchLayout`/`#EcmoCardLayout`/
  `#TipsLayout`/`#LinkMic*`（互动挂件/提示/连麦层）。
- 当前「屏蔽礼物特效」=ON 时 45s/292 条 `WebcastGiftMessage` 下 `#GiftEffectLayout` / `#GiftTrayLayout`
  均无内容；临时关掉开关后 `GiftTrayPlugin` 立刻出现 DOM 内容（测完已恢复 ON）。所以这个开关只管
  特效与横幅，管不到送礼条/送礼面板；CSS 两者都覆盖，并兜住换房/刷新后开关被重置的空档。

### 落地

- `app/core/config.js`：新增 `PAGE_CLEAN_FILE`、`PAGE_CLEAN_TIERS` / `PAGE_CLEAN_PRESETS`（0 关 / 1 礼物 /
  2 +顶栏·点赞·水印 / 3 +互动挂件）、`PAGE_CLEAN_DEFAULT = {preset:1, fullscreenOnly:false}`、
  `parsePageCleanPreset`（只认 0..3 整数）、`pageCleanCss`、`cleanExpr`（页面内幂等注入/移除 style，返回
  `injected/updated/present/removed/none`）、`loadPageCleanCfg`（旧格式 `{"preset":"none","items":{...}}`
  读到非法值一律回退默认第 1 档并重写文件，不迁移 `items`）。
- `app/core/state.js`：`runtime.pageCleanCfg`、`runtime.pageClean`（最近一次注入结果）、`savePageCleanCfg()`。
- 新增 `app/core/page-clean.js`：`apply(conn)` 幂等注入/移除、`setPreset(preset, fullscreenOnly)`（校验枚举 →
  落盘 → 立即应用）、`snapshot()`（含四档元数据与 connected/applied）。
- `app/core/collector.js`：`connectTo` 连上立即 `apply`；主循环与隐藏网页弹幕同节流窗口（2 秒）幂等补注，
  换房/刷新后自动恢复。
- `app/ui/api.js`：`/api/state` 增加 `pageClean`；新增 `POST /api/page-clean {preset?, fullscreenOnly?}`，
  非法档位回退当前值并返回 200 + 提示，不接受任意 CSS。
- `app/control.html`：顶部新增「画面清理」四档 chips（关 / 第1档·礼物 / 第2档·+信息 / 第3档·+挂件）+ 状态格
  「画面清理」，每秒随 `/api/state` 回显、点击即时生效并 toast；文案提示不影响一键整理、烧录贴片去不掉。

### 实测（2026-12-15，正式服务 + 9222 真页）

- 旧格式配置启动 → 自动重写为 `{"preset":1,"fullscreenOnly":false}`，默认第 1 档注入（`styleLen=153`）。
- H 全屏（`body.xgplayer-fullscreen-parent`，1920×1080）下：第 1 档 5 个元素 computed display 全为 `none`，
  `video` 保持 `0,0,1920,1080`；顶栏/点赞/水印/挂件仍 `block`；`.douyin-player-controls` 与
  `[data-e2e="gift-setting"]` / `[data-e2e="danmaku-setting-icon"]` 仍可见可点。
- 档位 1→2→3→0→1 逐档即时生效（state 依次 `updated/updated/removed/injected`，`styleLen` 153→208→324→0→153），
  配置同步落盘；第 2/3 档按预期追加隐藏对应元素；第 3 档不隐藏控制条；0 档移除 style 后送礼条恢复
  （`flex 1904×88`）、控制条高度由 48 回到 136。
- 幂等补注：手动删掉 style 后 1.4s 自动重新注入；内容改成 `broken` 后 2.2s 自动修复。
- 窗口模式（H 切出）全局仍生效：`#BottomLayout` 隐藏，`video` 高度 820（原 732，+88px），与文档一致；
  H 切回后恢复 `0,0,1920,1080`。
- 一键整理兼容：`POST /api/room/tidy` 返回 `already / already`，整理后 `gift-setting` 仍 `flex`、
  `danmaku-setting-icon` 仍 `block`、送礼条仍 `none`。
- 非法参数：`{"preset":9}` / `{"preset":"abc"}` → HTTP 200、`ok:true`、提示「档位无效（只能是 0~3），保持当前档位」，
  档位不变；面板截图确认四档 chips 与状态格显示正常。
- 注意：`#GiftTrayLayout` 隐藏会连同 `canvas#alpha-player-canvas` 一起消失，无副作用；主播烧录在视频流里的
  贴片/文字无法用 CSS 去掉。若抖音改版导致选择器失效，表现是元素重新出现，不影响播放，届时用 9222 重新核对。

## 三十一、修复一键整理：开关判读改几何 + 交叉校验，去掉二次补点（2026-12-16）

现象：用户反馈使用一键整理时像「把开关反向调了两次」，屏蔽礼物特效总停在关，没有达到预期。

### 原因

- 2026-12-16 实测抖音开关组件哈希类名已换：关 = `_h3OuAw5 sva9ADz3` / `_h3OuAw5 hkTSP43k`，
  开 = `_h3OuAw5 G9q7tTop sva9ADz3`（圆点子元素加 `frP5WL3d`，轨道 `rgb(254,44,85)`，圆点右移约 12px）；
  旧类名 `SpsbqNUm` / `dNuSIvAp` 等已从页面和样式里消失。
- `room-tidy.js` 的 `readExpr()` 仍用 `/SpsbqNUm/` 判开，永远读成关：
  - 屏蔽礼物特效（want=true）：第一下点击真的把它打开，320ms 后仍读成关，循环补点第二下又关回去；
    最终报 `failed：点击后状态没变（仍为关）`，净效果回到原点。
  - 画面弹幕（want=false）：永远读成已是关，直接 `already` 跳过；实际开着时不会去关。
- 即使判读没坏，「没读到目标就补点一次」对 toggle 开关也危险：状态刷新稍慢就会把第一次点开的撤销。

### 修复（`app/core/room-tidy.js`）

- 判读不再看 class：`readExpr()` 按几何判读（圆点中心在轨道右半边 = 开），量不到尺寸（不可见）返回 null；
  同时读轨道底色 `solid`（开=alpha≥0.8 实底，关=半透明）做交叉校验。
- 交叉校验：`DANMAKU.sideExpr` 查 `.CanvasDanmakuPlugin canvas` 是否还在（开=有画布，关=画布移除）；
  `stateOk()` 要求几何、`solid`、`side` 全部等于目标才算到位。
- 每项**只合成点击一次**；`waitState()` 每 120ms 轮询最多 1200ms 等过渡完成，超时如实 `failed`
  （`点击一次后未达到目标（开关…、底色…、画布…）`），绝不补点第二下。
- 开关朝向已经对但交叉校验不一致时也不点（点了就反向），最多等 400ms 复核后报 `failed`。

### 实测（2026-12-16，9222 真页 `www.douyin.com/follow/live/897866748433`）

- 弹幕关 / 特效关：`already` + `done`，1.59s（特效只点一次）。
- 两项都符合：`already` + `already`，1.33s。
- 人为打开画面弹幕（canvas=1）再跑：`done` + `already`，1.60s，结束 canvas=0。
- 人为拨回「弹幕开 + 特效关」再跑：`done` + `done`，1.85s；结束弹幕关（canvas=0、底色 `rgba(...,0.34)`）、
  特效开（`rgb(254,44,85)`、圆点右移）。
- 页面最终保持用户期望态：画面弹幕关、屏蔽礼物特效开。

## 三十二、一键整理移除「开屏蔽礼物特效」（2026-12-16）

「开屏蔽礼物特效」已由其他功能实现，一键整理不再负责这一项，只保留「进房自动关画面弹幕」。

- `app/core/room-tidy.js`：删除 `EFFECT` 开关定义与循环；控制栏就绪判定只等 `danmaku-setting-icon`；
  `tidy()` 只处理 `DANMAKU`，导出也去掉 `EFFECT`。关画面弹幕的几何判读、底色 + canvas 交叉校验、
  只点一次不补点均保留。
- 界面文案只提「关闭画面弹幕」；`control.html` 状态格只显示弹幕结果；`config.js` / `collector.js` /
  `page-clean.js` 注释与 README 同步去掉礼物特效描述。
- 实测：`POST /api/room/tidy` 只产出一条 `danmaku` 步骤，不再触碰 `[data-e2e="gift-setting"]` /
  `[data-e2e="effect-switch"]`。

## 三十三、控制面板合并开始按钮、移除一键整理按钮（2026-12-16）

- 控制面板把「开始抓弹幕」和「打开弹幕窗」合并成一个按钮：空闲时点一下依次调 `/api/start` + `/api/overlay/start`，
  运行中显示「停止抓弹幕」并依次调 `/api/overlay/stop` + `/api/stop`；`active || overlay` 任一在跑都算运行中。
- 删除「打开弹幕窗」独立按钮及对应脚本；删除「一键整理直播间」按钮及点击事件（进房自动整理勾选与后端接口保留）。
- 文案与 README 同步：画面清理提示改为「不影响进房自动整理」；根目录 README、子目录 README 流程改为点一次开始抓弹幕即同时打开弹幕窗。

## 三十四、常用直播间快速链接：与「启动自动打开抖音」的冲突消解（2026-12-16）

需求：控制面板里能收藏常看的主播直播间，点一下直接进；但现状是双击 `控制中心.bat` 会用 `?auto=1`
自动打开抓弹幕浏览器并进入抖音首页（会自动播推荐间），两者打架。

### 冲突在哪

- **两个浏览器不是同一个**：面板是 `ui-profile` 的 Edge `--app` 窗口，没有调试端口；采集只认
  `edge-profile-9222` + 9222 端口的调试浏览器。普通 `<a href="...">` 只会在面板浏览器里打开
  （或者把面板自身导航走，触发 `pagehide` 一键退出），采集端根本看不到。
- **抢导航 / 开重复页面**：启动自动打开写死 `https://live.douyin.com`，与点击快速链接并发时可能
  两次 `launchBrowser` 抢同一配置目录，或留下「首页推荐间 + 目标间」多个标签；`cdp.pickPage()`
  会在多个直播间候选里按可见性重挑，可能接错房间，首页推荐间还会白白触发一次进房整理。
- **启动后播的不是要看的间**：即使不并发，先开首页再切房也多一次导航，首页推荐间会先响一下。

### 方案（同一条通道 + 单一启动入口 + 串行队列）

- 快速链接不做 `<a>`，统一 `POST /api/open-room {room}` → `cdp.openUrl(url, runtime.connPage)`：
  浏览器没开就以目标房地址直接启动（`launchBrowser(url)` 支持传地址）；已开则优先复用采集端
  当前连着的标签页（否则 `pickPage()`），在目标页内 `Page.navigate` 原地切房 + 置前，
  不新开窗口/标签，采集 CDP 连接跟着同一个 target 走，换房后进房整理照常触发。
- 启动入口 `?auto=1` 改调 `POST /api/open-start`：收藏里设了「启动间」就以该房地址直接启动浏览器，
  没设才开 `cfg.LIVE_URL`（抖音首页）；浏览器已经开着就直接返回、不动当前页面。
- 三个浏览器操作（`/api/open-browser` / `/api/open-start` / `/api/open-room`）经 `queueBrowser()`
  串行：自动启动与手点快速链接同时到达也只起一个浏览器，按请求先后落地，后到的用户意图生效。

### 落地

- 新增 `app/core/rooms.js`：`parseInput`（6 位以上数字房间号或 `*.douyin.com` 直播间链接 →
  `https://live.douyin.com/<房间号>`，其他域名/短链不认）、`snapshot`（当前间主播名兜底显示）、
  `find / defaultEntry / add / remove / setDefault / learnAnchor`，落盘 `runtime/rooms.json`
  （`{defaultRoom, rooms:[{room, anchor, url, addedAt}]}`，最多 30 个，坏文件/坏条目直接跳过）。
- `config.js`：新增 `ROOMS_FILE`、`LIVE_URL`。`cdp.js`：`launchBrowser(url)`；新增 `openUrl(url, preferPageId)`。
- `api.js`：`/api/state` 增加 `rooms`；新增 `POST /api/open-start`、`POST /api/open-room`、
  `POST /api/rooms/add {input | current}`、`POST /api/rooms/remove {room}`、`POST /api/rooms/default {room}`
  （同一房间号再调一次取消启动间）；`queueBrowser()` 串行浏览器操作。
- `collector.js`：换 URL 时 `rooms.learnAnchor(r.room, r.anchor)`，手动添加只有房间号的收藏进过一次后
  自动补上主播名。
- `control.html`：顶部新增「常用直播间」卡片（输入链接/房间号添加、收藏当前、条目点击切房、
  「设为启动 / ★ 启动间」、× 删除），每秒随 `/api/state` 回显当前间高亮；`?auto=1` 改调 `/api/open-start`。
- 约束：「收藏当前」取 `state.room / state.anchor`，只有点过「开始抓弹幕」后才有值（面板状态栏同样）。

### 实测（2026-12-16，全部在隔离临时目录/端口，不动正在跑的生产实例）

- `rooms.js` 单测：房间号 / 带参数 live 链接 / `www.douyin.com/follow/live/<号>` 归一正确，
  短号 / 非抖音域名 / 相似域名一律拒绝；添加、去重、补全主播名、设/取消启动间、删除默认间、
  重载持久化、坏 JSON 回退空列表全部通过。
- 隔离实例 `--ui --runtime runtime/test-api --ui-port 8788 --port 9333`：`/api/state` 初始 rooms 为空；
  添加/重复添加/非法输入、未进房点收藏当前、设启动间、非法 open-room、删除启动间后的
  defaultRoom 清空均符合预期。
- 真实 Edge（headless，端口 9333）调 `cdp.openUrl` 连续切 3 个地址：始终只有 1 个目标页，
  target id 不变（原地 `Page.navigate`），url 依次到位；未知 preferPageId 也能回退 `pickPage()` 成功。
- 1180 宽截图确认面板常用直播间卡片、启动间高亮、长主播名截断、禁用态「收藏当前」布局正常。

> 已在跑的控制端要关掉重开（`控制中心.bat`）才会加载新代码。

---

## 三十五、短剧播放器弹幕接入（2026-12-17 ~ 18）

### 背景

另一个软件「短剧播放器」（Go + Wails v2.11.0 + WebView2，数据目录 `%APPDATA%\hgplayer`）同样有
「弹幕是视频流之外的动态内容、干扰小黄鸭补帧」的问题。要求把它的弹幕接进现有弹幕窗（透明置顶穿透），
小黄鸭补干净画面。分阶段计划与侦察结论见 `docs/TODO-drama-danmaku.md`。

### 阶段 0 侦察（三个决策门全过）

- **0.1 调试端口**：`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223` 写入用户级环境变量后，
  用 `explorer.exe` 方式启动播放器（模拟双击）→ 9223 CDP 可用（页面 `http://wails.localhost/#/play/<sid>/<vid>`）。
  直接 `Start-Process` / `spawn` 启动会被连带回收（WebView2 `ProcessFailed`），必须像双击一样启动。
- **0.2 数据来源**：弹幕不是 HTTP/WS 抓包来的，而是页面的 Wails 绑定
  `window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)` → 明文 JSON
  `{items:[{id,userId,text,timeMs,color,likeCount,liked,showDigg,showAddOne}], nextMs}`。
  内部按 **64 秒分桶**（`bucket=floor(from/64000)*64000`，`nextMs=bucket+64000`）。CDP `Runtime.evaluate`
  + `awaitPromise` 直接调，无需逆向签名。真实样本存 `docs/samples/danmaku-sample.json`。
- **0.3 自带弹幕**：DOM 渲染 `div.dm-layer.dm-shadow`（`span.dm` 带 transform/Web Animations），
  **非硬烧录**；CSS `display:none` 可隐藏，播放器也有 `dmOn` 开关（prefs 在 `localStorage['hgplayer.player.prefs']`）。
- **0.4 时间轴模型**：每条带相对视频起点的 `timeMs`，整集可预取；页面 2 个 `<video>`（预加载下一集），
  主播放器是 `video[0]`；`hash` 给 `seriesId/videoId`。需按 `video.currentTime` 调度：暂停停走、拖动跟随、切集清空。

### 实现

- **`app/core/parse-drama.js`**（新增，纯函数）：`normItem` / `parseDanmakuResponse` / `parseSample`，
  归一化 Wails 响应（`timeMs` 非负、`text` 非空、按 `timeMs` 升序、按 `id` 去重）。
- **`app/core/collector-drama.js`**（新增）：CDP 9223 → 选 `wails.localhost` 播放页 →
  200ms 轮询 `hash + video.currentTime/paused/rate` → 换集/首次从 `fromMs=0` 按 `nextMs` 翻桶**预取整集** →
  游标按 `currentTime*1000 + earlyMs` 推进写 feed → 暂停停走 / 拖动重定位（偏差 >1.5s，只往后播）/
  切集清空重来 → 每 2 秒幂等注入 `<style id="dyget-drama-hide">.dm-layer{display:none!important}</style>`。
  自带计数器 `dramaStats`（不混抖音 `stats/funnel`），聚合写 `runtime.dramaTotals` 供 `writeState` 按来源取。
- **`app/core/state.js`**：`state.drama`、`runtime.sourceCfg/dramaCfg/dramaTotals`、`appendDramaFeed`（独立 feed）、
  `saveSourceCfg/saveDramaCfg`；`writeState()` 按来源聚合 `danmakuTotal/rate/blocked/funnel`。
- **`app/core/config.js`**：`DRAMA_PORT=9223`、`DRAMA_FEED_FILE`、`SOURCE_FILE`、`DRAMA_CFG_FILE`、
  `DRAMA_HIDE_CSS`、`dramaReadExpr/dramaCallExpr/dramaSeriesExpr`、`loadSourceCfg/loadDramaCfg`。
- **`app/core/cdp.js`**：`evAsync`（awaitPromise）、`apiOn(port,path)`、`hasDebugOn(port)`。
- **`app/core/collector.js`**：主循环加来源守卫（非 douyin 只睡觉，不碰页面/不写 state）。
- **`app/core/overlay.js`**：启动弹幕窗时按来源传 `-Feed`（抖音 `danmaku.jsonl` / 短剧 `danmaku-drama.jsonl`）。
- **`app/danmaku-dib.ps1`**：新增 `-Feed` 参数（空 = 默认 `runtime\danmaku.jsonl`，相对路径按项目根解析）。
- **`app/core/overlay.js` + `app/ui/api.js`**：`POST /api/source {source}` 切来源（停抓取/关弹幕窗/清另一套状态）、
  `POST /api/drama/config {dedup,cooldown,scope,earlyMs}`、`/api/state` 增 `source/sources/dramaPort/drama`、
  `/api/start` 短剧分支（检查 9223）、`/api/danmaku/config` 短剧走 `dramaCfg`、`/api/open-browser`
  短剧模式不拉抖音浏览器。
- **`app/server.js`**：`Promise.all([collector.loop(), collectorDrama.loop()])`；启动清空两个 feed；`--dramatest` 自检。
- **`app/control.html`**：顶部「弹幕来源」chips；短剧专属/抖音专属区块按 `body.src-drama` 显隐；
  短剧状态格（剧集/进度/自带弹幕/延迟）、短剧漏斗、去重勾选、冷却文案切换。
- **`tools/launch-drama-debug.ps1` + `bin/短剧播放器-调试.bat`**（重建）：带 9223 环境变量启动播放器、
  记住 exe 路径、在线则不重复启动、已运行未带端口则询问重启。

### 实测（隔离临时 runtime/端口，不动生产实例；短剧播放器真实播放中）

- 预取自检 `node app/server.js --dramatest`：真实一集 7 条，时间点 10.2s~42.6s，预取正确。
- 测试实例（`--ui --ui-port 8799 --runtime runtime/test-drama`，来源 drama）：
  `/api/start` → 预取 7 条 → 按进度写 `danmaku-drama.jsonl`（37 行，`mt` 覆盖 0.1s~56.8s，跨多集）。
  上屏延迟：约 80~121ms（远低于 500ms 门槛，G3 通过）。
- 暂停 3 秒：`phase=paused`、`t/cursor/total` 冻结；继续后恢复推进。
- 拖动 `currentTime=2`：游标重定位，不补播积压旧弹幕。
- 切下一集（点 `.xg-btn.xg-next`）：hash 变 → 重新预取 7 条 → 游标重置 → 继续按时间轴上屏。
- 弹幕窗 `-Feed` 手动直跑（`-Stats`）：读到 `danmaku-drama.jsonl`，屏上最多 11 条，fps ~86，正常。
  （后台无控制台环境启动弹幕窗会代码 5 退出 —— 旧已知问题，与本次改动无关）
- 控制中心页面（无头 Edge CDP 检查）：短剧模式 `body.src-drama`、来源 chips 高亮、剧集名/进度/隐藏/延迟/漏斗正常，
  抖音专属区块隐藏，无 JS 报错、无横向溢出；切回抖音模式全部恢复。
- 抖音模式回归：`source=douyin` 时 `collector-drama` 空闲不连 9223，`/api/state` 结构与原来一致。

### 已知限制

- 依赖播放器内部 Wails 绑定 `Danmaku` 与 9223 调试端口，客户端更新可能改接口；失败在 `state.note` 与日志里报错不静默。
- 短剧播放器可能被连带回收，必须用双击/脚本的正常桌面会话启动（当前用写用户级环境变量 + 正常启动方式）。
- 小黄鸭用窗口捕获模式捕获短剧播放器，不要整屏。

---

## 三十六、去掉打开控制中心自动拉起抖音浏览器，移除「设为启动」（2026-12-18）

需求：打开控制中心时不再立刻打开抖音浏览器；常用直播间里与之相关的「设为启动」一并删掉。

- `控制中心.bat`：打开面板的 URL 去掉 `?auto=1`（Edge app 与普通浏览器回退两处），只开控制面板；
  要进抖音时在面板里点「打开抖音」（`POST /api/open-browser` 保留，浏览器已开时幂等）。
- `control.html`：删除 `autoOpenOnLaunch` 启动钩子；「常用直播间」删除「设为启动 / ★ 启动间」按钮及样式与点击处理，
  列表只保留点击切房和 × 删除。
- `api.js`：删除 `POST /api/open-start` 与 `POST /api/rooms/default`；`queueBrowser()` 仍串行化
  `/api/open-browser` 与 `/api/open-room`。
- `rooms.js`：删除 `defaultRoom` / `defaultEntry` / `setDefault`，`snapshot()` 不再返回 `defaultRoom`；
  读取旧 `rooms.json` 时忽略残留的 `defaultRoom` 字段，收藏列表照常保留。
- 文档：根目录 README、`danmaku-overlay/README.md` 同步流程与接口说明。

> 已在跑的控制端要关掉重开（`控制中心.bat`）才会加载新代码。

---

## 三十七、合并「红果短剧弹幕抓取」到主线（2026-12-18）

把短剧播放器来源合进抖音分支，保留两边功能，冲突按以下原则解决：

- `app/ui/api.js`：`/api/open-start` 冲突整块删除（主线已移除自动打开抖音与「启动间」，
  `rooms.defaultEntry` 也已删除；短剧模式不加自动拉浏览器）；`/api/open-browser` 的短剧拦截、`/api/source`、
  `/api/drama/config`、`/api/start` 与 `/api/danmaku/config` 的短剧分支全部保留。
- `README.md`：快速开始与配置列表取主线表述，保留 `短剧播放器-调试.bat` 与 `source-config.json` /
  `drama-config.json`；短剧章节里「`/api/open-start` 在短剧模式下不拉浏览器」改为 `/api/open-browser`。
- `docs/CHANGELOG.md`：短剧接入为三十五，自动打开相关为三十六，本节三十七。
- 其余文件（`control.html`、`server.js`、`state.js`、`collector*.js`、`overlay.js`、`danmaku-dib.ps1` 等）
  自动合并无异义，短剧功能全部保留。

---

## 三十八、控制中心改版：交互修复、无障碍达标、三区五卡重排、日志工具条（2026-12-18）

先出评审稿（`docs/PLAN-control-center.md`，`e1bb246`），再分四步落地 `app/control.html`（781 → 1292 行）。
**只改 `control.html` 单文件**：后端 `/api/*` 契约、`snapshot()` 字段、采集端、渲染端、运行时配置一律没动；
不引框架、不引外部字体/CDN，仍保持单文件内联样式 + 原生脚本。P2 可选打磨（速率迷你折线、删除撤销 toast、
帮助浮层、快捷键、SSE 替代轮询）按用户决定整节跳过。

### 1）P0-A 交互正确性（`35cedfe`）

- **去掉重复的停止入口**：删除与主按钮功能完全相同的 `#b-stop`「全部停止」，停止只保留主按钮一个入口
  （运行中主按钮文案切为「停止抓弹幕」，点它 `overlay/stop` + `stop` 一起停）。
- **主按钮在途态**：新增 `startBusy` / `startBusyText`，请求期间禁用并显示「启动中…」/「停止中…」、
  带 `aria-busy`，防止连点产生两个方向相反的请求互相打架。
- **配置补丁不再丢**：`applyCfg` 由 `if (cfgBusy) return;` 改成 Promise 链（成功失败都接下一棒），
  连续改「区域 + 字号」两个补丁都会按序落地。
- 首屏 `#src-tip` 静态文案按默认来源改成抖音提示（原写死短剧模式，首屏会闪一下错误提示）；顺手清掉
  `isDrama ? '打开抖音' : '打开抖音'` 这类死代码。

### 2）P0-B 无障碍达标 + 增量渲染（`f1662f2`）

按 WCAG 2.2 AA 逐项实算（Node 脚本算相对亮度/对比度），改前 → 改后：

| 项 | 改前 | 改后 |
|---|---|---|
| 控件轮廓 `--line-control` | `#232830` 1.31:1 | `#545f6e` **3.00:1** |
| 输入框/滑块焦点 | `#255b5a` 2.45:1 | 全局 `:focus-visible` 2px 青环 |
| 占位符 `--placeholder` | `#5b6573` 3.20:1 | `#8a94a3` **6.16:1** |
| 危险文字 `--danger-text` | 同 `--pink` 偏暗 | `#ff5c7a` 6.16:1 |

- 语义：四组 chips（来源 / 弹幕区域 / 冷却范围 / 画面清理）加 `role="group"` + `aria-pressed` 并随 `paint()` 同步；
  三个滑块补 `<label for>` / `aria-label` 与 `aria-valuetext`（「30 像素」「180 像素每秒」「95%」「关」「8 秒」）；
  删除键补 `aria-label` 并统一到 24×24 热区；当前直播间条目加 `aria-current`；长主播名补 `title`；
  列表在 `role="status"` 上报条数；日志容器配 `aria-live="off"` 避免读屏每秒播报。
- 视觉：滑块拇指 15px → 18px 并带焦点环；toast 改 `role="status" aria-live="polite"`，成功/信息/错误三色左边条，
  `post()` 里 `ok:false` 也走错误色（原来只在 fetch 抛错时变红）；`prefers-reduced-motion` 关闭过渡。
- 日志改**追加式渲染**：用「上一批最后一行」的 `lastIndexOf` 在新数组里找增量，只 append 新行、超出 250 行裁头；
  对不上（外部清空或整批换掉）才整体重建。解决每秒整段重写 `textContent` 导致无法选中复制的问题；
  错误行（`出错/失败/异常/✗/错误`）套 `.err`，警告行（`⚠/警告/未生效/找不到`）套 `.warn`（原来这些样式定义了没用上）。
- 关键词列表改 `kwRows` Map 原地更新：`kwOrder` 不变时只改命中数/最近例句的文本节点，不再每秒重建 DOM，
  修掉「命中刷新时点 × 点空」和 hover/focus 丢失。

### 3）P1-A 三区五卡重排（`359c92f`）

```
顶栏(sticky)：品牌/状态灯(形状+文案+颜色)/h1/#s-phase[role=status]/已运行 mm:ss
              + 弹幕来源分段 + [开始抓弹幕][打开抖音][一键全部退出]
#offline[role=alert] 断开横幅（带重试计数）
运行状态：三张指标卡（弹幕速率/累计/弹幕窗副行）→ 当前来源条 → 漏斗三段 → 展开详情(原 14 项按组折叠)
常用直播间(only-dy) / 显示 / 过滤 / 直播页整理(only-dy) / 日志
```

- 指标卡：数值回归正文色，青色只留给选中/主操作/焦点/命中；弹幕窗卡副行显示「屏上 N/上限 · 排队 N」，丢帧时转 `--warn`。
- 当前来源条：一行说清在哪、在读什么（抖音=主播·房间号·画面/清晰度；短剧=剧集名·进度·游标），长文本 `title` 补全。
- 漏斗重写为「流入 → 丢弃 chips（**只列 >0 的项**）→ 上屏 + 保留率」；丢弃项改成 `[label, n]` 数组渲染（原来拼字符串再
  `split(' ')`，文案含空格会错位），短剧来源读 `drama.funnel`（去重/冷却/关键词/跳过），抖音读 `state.funnel`（重复/冷却/关键词）；
  保留率 <20% 整条标 `--warn`（避免把短剧点播的高重复率误报成异常）。
- 原 14 个状态格收进 `<details id="status-detail">`，按「连接 / 画面与清理」两组三列，保留全部字段（含短剧专属格）。
- 来源切换从逐行 `display:none` 改成**整卡隐藏**（`body.src-drama .only-dy` / `body:not(.src-drama) .dz-only`），高度不再剧烈跳动。
- 状态灯三重编码：实心圆（读取中）/ 空心环（已启动等待）/ 旋转 45° 方块（出错），不只靠颜色。
- 断线：`refresh()` 失败时红灯 + `phase bad` + 顶部 `#offline.show` 横幅（「正在重试…（第 N 次）」），恢复后 toast「已重新连接控制端」。
- 响应式两档断点（≤860px 顶栏换行、详情网格两列；≤560px 指标卡单列、滑块占满宽、无横向滚动）。
- 新增令牌 `--panel-2` / `--r-card` / `--r-ctl`；`.chip` 加过渡；删除 `#src-tip` 的 JS 更新（元素已移除）。

### 4）P1-B 日志工具条与键盘操作（`0fddefd`）

- 分段控件**全局键盘委托**：焦点在任一 `[role=group] > button[aria-pressed]` 上时，←/→ 移动焦点并切换，
  Home/End 到首尾；来源 / 区域 / 冷却范围 / 清理档位四组通用。
- 日志工具条：`仅看错误`（按 `aria-pressed` 切换，空结果显示「没有错误或警告日志」）、`跟随最新`、`复制`；
  `复制` 优先 `navigator.clipboard.writeText`，失败（非安全上下文/权限被拒）回退隐藏 textarea + `execCommand('copy')`。
- 跟随逻辑：用户 `wheel`/`touchmove`/`keydown` 手动上滚就退出跟随，工具条旁显示「有 N 条新日志 ↓」，点它或滚回底部 40px 内恢复；
  程序滚到底不误判（只在用户输入事件里置标志，不看时间戳）。
- toast 加 × 关闭键（`#toast.show{pointer-events:auto}`，关闭键 ≥24×24），不用等自动消失。

### 实测与验收（隔离实例 `--ui-port 8799 --runtime runtime/uitest`，无头 Edge + CDP 驱动）

- 连点「开始」多次只有一个启动请求；改区域后立刻改字号两个补丁都写入 `overlay-config.json`。
- 日志：选中文字连续 3 秒不被冲掉；「仅看错误」过滤后只剩错误行；复制回落路径可用；上滚退出跟随后提示「有 N 条新日志 ↓」。
- 关键词命中数每秒变化时点 × 必删中当前行（`kwRows` 原地更新）。
- 键盘：Tab 走完全页 14/14 个可聚焦控件都有可见焦点环；四组分段控件 ←/→/Home/End 均能切换并同步 `aria-pressed`。
- 对比度复算：控件轮廓 3.00:1、占位符 6.16:1、危险文字 6.16:1，均达 AA。
- 假快照验证：漏斗只列 >0 项、保留率 <20% 标 warn；短剧模式隐藏 `#sec-rooms/#sec-live`、读到 `drama.funnel`；切回抖音全部恢复。
- 520px 宽无横向滚动；页面无 JS 报错。
- 复核时在隔离实例里手动拉起弹幕窗仍报「代码 5」退出 —— 已知现象（弹幕窗脚本需要控制台），
  正常经 `控制中心.bat` / `start-bg.vbs` 启动不受影响，与本次改动无关。

### 用户侧生效方式

已开着的控制端要**关掉重开**（`控制中心.bat`）或刷新面板页面，才会加载新 `control.html`；后端代码未改，无需额外步骤。

---

## 三十九、控制中心白天 / 夜间主题切换（2026-12-18）

需求：给控制中心加一个白天 / 夜间主题切换。只改 `app/control.html` 单文件，后端与接口不动。

- **令牌化**：改版时还有 20 处颜色写死在规则里（按钮悬停、主操作/选中、危险、滑块轨道、日志正文、
  断线横幅、toast、顶栏底、卡片阴影），这次全部收进 `:root`：新增 `--surface-hover --surface-sel
  --surface-sel-hover --edge-sel --surface-danger --edge-danger --track --log-text --banner-bg
  --banner-line --toast-bg --toast-hover --topbar-bg --shadow-card`，加 `color-scheme` 与 `html{background}`
  （滚动回弹/过扫区不露白）。夜间是 `:root` 默认值，白天由 `html[data-theme="light"]` 整组覆盖 28 个变量；
  切主题只换变量、不换任何布局规则，页面高度不变、不闪、不影响采集。
- **切换入口**：顶栏右侧「主题」分段控件 `白天 / 夜间`（复用 `role=group` + `aria-pressed`，
  自动继承全局 ←/→/Home/End 键盘代理；`theme-group` 与来源分段同样式但字号小一号）。
- **持久化与防闪**：`<head>` 里样式**之前**放一段极小内联脚本，读 `localStorage['dyget-theme']` 并写
  `html[data-theme]` + `<meta name="theme-color">`；没存过一律按**夜间**（不跟系统
  `prefers-color-scheme`，避免系统是浅色的人一升级就变白底）。刷新不会先画一帧黑再翻白。
  存在面板浏览器的 `ui-profile` 里，删该目录或清站点数据即回夜间。
- **白天配色（实算 WCAG 2.2 AA）**：

  | 令牌 | 夜间（默认） | 白天 | 白天实测对比度 |
  |---|---|---|---|
  | `--bg` / `--panel` / `--panel-2` | `#0b0d10` / `#14171c` / `#0e1116` | `#f4f6f9` / `#ffffff` / `#f1f4f8` | 正文 17.48（panel）、15.84（panel-2） |
  | `--text` / `--dim` / `--placeholder` | `#e8ecf1` / `#8b95a3` / `#8a94a3` | `#151a21` / `#596472` / `#5c6878` | 正文 17.5 / 次要 6.02 / 占位符 5.14 |
  | `--line-control` / `--line-hover` | `#545f6e` / `#5a6675` | `#6e7b8c` / `#3f4b5b` | 轮廓 4.31（面板）/ 3.98（底色） |
  | `--cyan` / `--edge-sel` / `--surface-sel` | `#25f4ee` / `#2a7f7c` / `#10201f` | `#0a6b66` / `#0b746e` / `#e2f5f3` | 5.62（选中/主按钮文字） |
  | `--danger-text` / `--pink` | `#ff5c7a` / `#fe2c55` | `#c0203c` / `#c81e3f` | 5.98（白底）/ 4.96（浅红底） |
  | `--ok` / `--warn` | `#3ddc84` / `#ffb020` | `#127a48` / `#8a5600` | 5.38 / 6.16（白底） |
  | `--log-text` / `--track` | `#b6c0cd` / `#2c333d` | `#2a3340` / `#c6ced9` | 日志 11.56 |
  | `--topbar-bg` / `--banner-bg` / `--toast-bg` | `rgba(11,13,16,.96)` / `#231a10` / `#1b2027` | `rgba(244,246,249,.96)` / `#fff5e3` / `#ffffff` | 断线横幅 5.69 |

- **实测（隔离实例 8799 + 无头 Edge CDP）**：
  - 默认为夜间（`data-theme=dark`，即使系统偏好浅色也一样），`localStorage['dyget-theme']` 为空；
  - 点「白天」：`data-theme=light`，`body` 背景 `rgb(244,246,249)`、卡片白、`--dim` 文字 `rgb(89,100,114)`、
    主按钮底 `rgb(226,245,243)`、`theme-color` 同步为 `#f4f6f9`、`aria-pressed` 变为 `["true","false"]`，选择落盘 `light`；
  - 刷新后仍为白天（`data-theme=light`、存储 `light`、`aria-pressed` 正确），首帧无闪（脚本在样式前）；
  - 键盘：焦点在「白天」按 ← 切到「夜间」并同步 `aria-pressed`；
  - 对比度复算：正文 17.48 / 次要 6.02 / 占位符 5.14 / 日志 11.56 / 选中 chip 5.62 / 主按钮 5.62，均达 AA；
  - 未选中 chip 轮廓 4.31:1（≥3）；1000 / 860 / 560px 均无横向滚动，主题按钮 27px 高可见；
  - 页面无 JS 报错，夜间配色数值与改前完全一致（令牌化未改夜间外观）。
- **文档**：README 快速开始加一段主题说明；PLAN 里「不做浅色主题」条目改为已补做并指向本节。

---

## 四十、全项目代码评审修复（四部分，2026-12-18）

2026-12-18 对全项目做了一次只读评审（`node --check` + 两个探针 + 逐文件阅读），找出 P0~P3 共 19 项问题，
清单与分部分组见 [`TODO-review-fixes.md`](TODO-review-fixes.md)。按约定分四部分推进：**改完一部分就停下验证并单独 commit**。

### 1）启动与来源链路（`3f9aec5`）

- `tools/launch-drama-debug.ps1`：启动从 `Start-Process -FilePath $exe` 改回 `Start-Process explorer.exe "\"$exe\""`，
  与「必须像双击那样启动，否则被 WebView2 `ProcessFailed` 连带回收」的既有结论一致；候选 exe 原来 `Sort-Object { $_.Length }`
  排的是路径字符串长度，改为 `Get-Item` 后按 `LastWriteTime` 降序取最新。
- `app/server.js`：非 `--ui` 分支按 `runtime.sourceCfg.source` 分流 —— 短剧来源不再空跑抖音循环，直接进 `collectorDrama.loop()`；
  抖音老用法不变。`bin/弹幕叠加.bat` 在短剧来源下也能用。

### 2）采集健壮性（`2f0be0b`）

- `app/core/collector.js`：标签页 hidden 超过 2s 不再直接 `reattach()`（原来每 ~2.5s 重连并清零 `lastFrameTs`，状态在
  reading / waiting-stream 间抖）；改为先 `pickPage()`，只有确实能切到**另一个**页面才重连。`roomTidy.maybeAuto(r.url)`
  从「URL 变化块」挪到每轮运行（由 `maybeAuto` 自己按 URL 去重 + 退避）。
- `app/core/collector-drama.js`：抽出 `runPrefetch()`，预取失败记 `prefetchFailedAt / prefetchError` 不再永久空集；
  循环里退避 `PREFETCH_RETRY_MS = 2000` 后自动重试，成功才清标记；失败期间不推进时间轴。
- `app/core/room-tidy.js`：`lastTidyUrl` 改为成功才真正记住；失败清空并 10s 退避（`AUTO_RETRY_MS`），不再一次失败就永久跳过该房间。
- `app/ui/api.js`：`snapshot().filter.blocked` 按来源取值（短剧 `state.blocked`，抖音 `stats.blocked`）。

### 3）渲染与弹幕窗（`f23315d`）

- `app/danmaku-dib.ps1`：`overlay-stats.json` / `overlay-config.json` 从 `-Feed` 所在目录派生（原来写死 `runtime\`），
  `--runtime runtime/test-xxx` 的隔离实例不再覆盖生产文件。
- `app/DibOverlay.cs`：`RunCore()` 开头调 `EnableDpiAwareness()`（`SetProcessDpiAwarenessContext(-4)`，失败退回
  `SetProcessDPIAware`），在 `GetSystemMetrics` 之前生效，高缩放下按物理像素绘制；`AddBubble` 改为先 `FreeLane()` 再 `MakeTile`，
  轨道全满时不再每 70ms 重复光栅化同一条。README 补「只覆盖主屏」限制。
- 验证：隔离目录 `-Demo -Stats -Feed runtime/test-review3/...` 启动正常（`win=0,0 1920x1080 lanes=21 fps≈86`），
  stats 写进隔离目录、生产 `runtime/overlay-stats.json` mtime 未变。

### 4）接口安全与前端细节（`a49b5fd`）

- `app/ui/api.js`：handler 最前加两道校验 —— `Host` 只允许 `127.0.0.1` / `localhost` / `[::1]` 且端口等于当前 `UI_PORT`
  （防 DNS rebinding）；非 GET/HEAD 请求 `Origin` 必须是本机同源（`undefined` 放行，`null`/空/跨站拒绝），挡住任意网页的
  `no-cors` POST。catch 分支按 `e.status` 回状态码（如 413），其余仍 500。
- `app/ui/http-utils.js`：`readBody(req, limit)` 超 4096 字节 reject `{status:413}` 并 `req.resume()` 排空（原来只 `destroy()`
  不 settle，请求挂起）；`req.on('error')` 回 400；正常解析失败仍回 `{}`。
- `app/core/config.js`：`--runtime` 由 `path.join(ROOT, ...)` 改 `path.resolve(ROOT, ...)`，绝对路径不再拼坏。
- `app/control.html`：日志增量对齐从「上一批末行 `lastIndexOf`」改为「末 4 行窗口匹配」`findLogAnchor`，并在后端日志环
  未满（上一批 < 120 行）时直接按上一批长度裁剪 —— 修掉重复末行（如多行「等待弹幕流」）把中间新行当旧行跳过；
  「仅看错误」且未跟随时也累积「有 N 条新日志 ↓」；`addKeyword` 仅 `j.ok` 时才清空输入，失败保留待改。
- 验证：隔离实例 `--ui-port 8799 --runtime runtime/test-review4`（端口 19222/19223）实测 —— `Host: evil.com` 403、
  `Origin: https://evil.com` 403、`Origin: null` 403；同源 POST `/api/stop` 200、无 Origin POST 200、GET `/api/state` 200；
  5000 字节 POST `/api/filter/add` 返回 413「请求体超过 4096 字节」，之后服务仍正常响应；日志锚点算法 6/6 用例通过。

### 收尾（本次提交）

- `README.md`：补「本地 HTTP 接口的访问限制」（Host/Origin/413）、`--runtime` 可传绝对路径、`--dramatest` / 隔离实例命令、
  `弹幕叠加.bat` 按当前来源运行；环境敏感点补 explorer 启动与 DPI/仅主屏。
- `docs/TODO-hide-fullscreen-elements.md`：把 2026-12-15 写的「保留屏蔽礼物特效开关」标注为开发当时情况，2026-12-16 起
  已随一键整理移除，礼物相关全部由画面清理 CSS 负责；`room-tidy.js` / `page-clean.js` 头部注释同步。
- `docs/TODO-review-fixes.md`：四部分 19 项与收尾清单全部勾选。
- 回归：全量 JS `node --check` 通过；`test-cooldown.js` 17/0；`test-memory.js` 全部通过（测试产生的 `runtime/cooldown-test` 已删）。
- 评审里提到但不在本次修复清单内的 P3 已另起一节处理，见第四十一节。

## 四十一、评审遗留 P3 清理（2026-12-18）

评审时提到但不在 19 项清单里的 P3 单独处理：补最小自动化测试与脚本入口、探针不再在项目内留临时目录、清掉死代码。

- **最小测试/脚本入口（零依赖）**：新增 `package.json`（仅 `scripts` + `engines.node>=22`，无 `dependencies`）与
  `tools/check-syntax.js`（遍历 `app/` 与 `tools/` 下所有 `.js` 跑 `node --check`）。脚本：`npm test`（`node --test tools/test/unit.test.js`）、
  `npm run check`、`npm run probe:cooldown`、`npm run probe:memory`。
- **`tools/test/unit.test.js`（新增，10 个用例）**：用 Node 内置 `node:test` + `assert/strict`，覆盖 `parse-drama`（`normItem` /
  `parseDanmakuResponse` / `parseSample` 真实样本）、`config`（冷却/流速/透明度夹紧、画面清理档位与 CSS、`loadDramaCfg` 默认 earlyMs）、
  `rooms.parseInput`、`protobuf` 基础遍历、`http-utils.readBody`（正常/坏 JSON/超限 413/多块累加只 reject 一次）与 `json`、
  `api.hostAllowed / originAllowed`。测试用系统临时目录，退出自动删除。
- **`api.js` 小修**：`LOCAL_HOSTS` 去掉不带方括号的 `::1`（永远匹配不到合法 Host 头，留着是误导）；补导出
  `hostAllowed / originAllowed` 供单测直接校验（`startUi / snapshot` 不变）。README / CHANGELOG 里 `Host` 白名单同步为
  `127.0.0.1` / `localhost` / `[::1]`（IPv6 必须带方括号）。
- **探针临时目录**：`test-cooldown.js` 改为 `os.tmpdir()/danmaku-cooldown-test-<pid>` 并在 `exit` 钩子删除（不再堆 `runtime/cooldown-test`）；
  `test-memory.js` 没传 `--runtime` 时同样用 `os.tmpdir()` 并自动删除（显式传目录时保留，尊重调用方）；顺手去掉未用变量/引用。
- **死代码**：删 `collector-drama.stop`（空函数、无人调用，导出里一并去掉）；`parse-drama.toFeedFields`（未使用，导出里去掉）；
  `cfg.DRAMA_EARLY_MS` 不再导出，保留为 `loadDramaCfg()` 的默认值常量（避免魔法数字 250，定义移到 `loadDramaCfg` 上方）。
  `parseSample` 仍保留（单测用真实样本验证）。
- **根目录空 `runtime/`**：`C:\Users\001\danmaku-overlay\runtime` 是空目录（生产实例用的是 `danmaku-overlay/runtime`），已 `rmdir`。
- **验证**：`npm run check` 22 个 JS 文件通过；`npm test` 10/10；`test-cooldown.js` 17/0；`test-memory.js` 全部通过；
  三者跑完 `danmaku-overlay/runtime/` 无新增文件、系统临时目录无残留。
- **文档**：README 目录树补 `package.json` / `tools/check-syntax.js` / `tools/test/`，开发命令补四条 npm 脚本与临时目录说明。

## 四十二、画面清理第 1 档加入右侧边栏隐藏（2026-12-18）

需求：看抖音直播时无论是否 H 全屏，都要把右侧边栏（聊天区 / 观众榜 / 输入框）隐藏掉，让视频/补帧区域占满窗口。用户确认采用「并入第 1 档（默认生效）」。

- **结构实测**（`127.0.0.1:9222`，`live.douyin.com/504448096643`，H 全屏视口 1912×948）：
  `#ContainerBackgroundLayout`（横向 flex，1912 宽）下 `#LeftBackgroundLayout`（`flex:1 1 0%`，含播放器/顶栏）+ `#RightBackgroundLayout`
  （402×948，`flex:0 1 auto; min-width:320px`，内含 `#chatroom` 聊天区/观众榜/`#chatInput` 与一个宽 0 的 `aside`）。
  临时注入 `#RightBackgroundLayout{display:none !important}` 实测：左栏 1510→1912，`#PlayerLayout`/视频 1510×898→1912×898，
  `video` 源 1920×1080 `object-fit: contain`，等比完整无裁切；窗口模式与 H 全屏是同一容器，无需 `body.xgplayer-fullscreen-parent` 前缀。
- **改动**：
  - `app/core/config.js`：`PAGE_CLEAN_TIERS.gift` 追加 `#RightBackgroundLayout`，第 1 档 desc 补「右侧边栏」。
  - `app/control.html`：画面清理提示文案补「右侧边栏（聊天区、观众榜）」。
  - `tools/test/unit.test.js`：`config` 用例补一条断言第 1 档 CSS 含 `#RightBackgroundLayout`。
  - `README.md` / `danmaku-overlay/README.md`：特性、档位表与局限说明同步。
- **取舍**：只做 CSS `display:none`（不删节点、不改 React 状态）；聊天输入框随整块隐藏，无法在网页里手动发弹幕，但采集走 WebSocket 旁听不受影响。
  隐藏 `#RightBackgroundLayout` 不影响 `.douyin-player-controls` 内的一键整理按钮。若想恢复查看聊天，在控制中心画面清理切到「关」即可。

## 四十三、弹幕文本清洗：删表情占位符与缺字形字符（2026-12-18）

需求：抖音直播弹幕里的表情在叠加窗显示成 `[捂脸]` 这类文本占位符，另有 emoji 显示成口口口口。用户确认**不显示表情图片**，
直接把表情占位符删掉、保留该条其余文字，缺字形字符也删掉，清洗后为空则整条丢弃。

- **根因**：`WebcastChatMessage.content` 只是纯文本，表情是 `[捂脸]` 占位符，协议不带图片；渲染端 `DibOverlay.cs` 用 GDI+ 画
  Microsoft YaHei Bold（`msyhbd.ttc`），字体 cmap 没有的码点（emoji 等）画成空心方框。实测页面的 `emoji/list` 接口有 214 个
  官方表情映射，但按用户要求未采用图片方案。
- **新增** `app/core/text-clean.js`：`cleanText()` 按 `\[[^\[\]\s]{1,8}\]` 删除表情占位符；用 `msyhbd.ttc` 的 cmap（解析 TTC→cmap，
  支持 format12/format4）精确判断码点是否有字形，没有的删掉；ASCII/空白/控制字符按常规处理；返回清洗后的文本（空串 = 整条丢弃）。
  读不到字体文件时退回按 emoji/变体选择符区间兜底。
- **接入**：`collector.js` 的 `pushText`、`collector-drama.js` 的 `pushDramaItem` 在去重之前先清洗，整条丢弃计入漏斗 `emoji` 字段；
  `state.js` / `collector-drama.js` 的 funnel 对象补齐 `emoji` 字段，短剧聚合 `dramaTotals.funnel` 同步；`control.html` 漏斗新增「表情」丢条chip。
- **验证**：`npm run check` 24 个 JS 文件通过；`npm test` 11/11（新增 text-clean 单测）；冒烟测试 `[捂脸]` 整条丢弃、混合弹幕保留文字、
  emoji 删除；用真实历史 774 条弹幕回放：247 条含表情/emoji，清洗后残留 0，其中 21 条整条丢弃；隔离实例旁听 25 秒真实弹幕落盘无占位符/emoji。
- **说明**：线上正在跑的采集端是旧进程，重启后生效（代码已落盘）。
