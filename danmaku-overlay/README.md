# 弹幕叠加（danmaku-overlay）

抖音直播 / 短剧播放器用「小黄鸭」补帧时，网页弹幕会把整屏变化率顶上去导致画面糊。
本项目把画面和弹幕拆开：小黄鸭只补干净的画面（网页/播放器弹幕用 CSS 藏掉），
我们用一层全屏透明窗口自己画弹幕，盖在小黄鸭输出之上。

> 详细的设计取舍、踩坑记录、历次实测数据见 [`docs/CHANGELOG.md`](docs/CHANGELOG.md)（按时间倒序的开发记录）。
> 短剧播放器接入的分阶段计划见 [`docs/TODO-drama-danmaku.md`](docs/TODO-drama-danmaku.md)。

## 快速开始

| 想做什么 | 双击 |
|---|---|
| 日常使用（推荐）：起控制端 + 打开控制台网页 | 仓库根目录 `控制中心.bat` |
| 短剧播放器：带调试端口（9223）启动播放器 | `bin/短剧播放器-调试.bat` |
| 老入口：不起控制台，直接采集 + 弹幕层（按 `source-config.json` 的当前来源跑抖音或短剧） | `bin/弹幕叠加.bat` |
| 把任意窗口置顶 + 鼠标穿透 | `bin/钉弹幕窗.bat` |

控制台流程：**打开抖音 → 挑直播间 → 开始抓弹幕**（同时打开弹幕窗，再点一次两个一起停），地址 `http://127.0.0.1:8787`。
双击 `控制中心.bat` 只打开控制面板，不会自动拉起抓弹幕浏览器；需要时点面板里的「打开抖音」（浏览器已经开着不会重复开）。
收藏在顶栏下方「常用直播间」卡，点条目会在抓弹幕浏览器里**原地切房**，不新开窗口。
双击后黑窗口会自己关掉（控制端跑在隐藏控制台里），只剩面板窗口。
弹幕层是全屏透明穿透窗口，点不到，关闭按 `Ctrl+Alt+D`。

**白天 / 夜间主题**：顶栏右侧「主题」分段控件，点「白天」或「夜间」立刻切换（也支持 ←/→ 键）。
默认是夜间；选过会记在本机面板浏览器的 `localStorage`（`dyget-theme`，存在 `ui-profile` 里），下次打开面板还是上次那套。
两套配色都按 WCAG 2.2 AA 实算过：夜间正文 15.1:1、白天正文 17.5:1，控件轮廓 ≥3.9:1，占位符 5.1:1；
颜色全部走 CSS 变量（`:root` 夜间 / `html[data-theme="light"]` 白天），切换只换变量不换布局，不闪屏也不影响正在跑的采集。

**短剧播放器流程**：双击 `bin/短剧播放器-调试.bat`（带调试端口 9223 启动播放器）→ 打开一集短剧 →
顶栏「弹幕来源」切到 **短剧播放器** → 点「开始抓弹幕」。
短剧弹幕按视频时间轴上屏，暂停停走、拖动跟随、切集自动重来；自带弹幕（`.dm-layer`）自动用 CSS 隐藏。
详见下文「短剧播放器来源」。

## 目录结构

```
danmaku-overlay/
├── 控制中心.bat             日常入口（仓库根目录，双击这个）
├── start-bg.vbs             隐藏启动器（仓库根目录，给控制端一个看不见的控制台）
├── bin/                     其他入口脚本
│   ├── 弹幕叠加.bat
│   ├── 短剧播放器-调试.bat  带 WebView2 调试端口（9223）启动短剧播放器
│   └── 钉弹幕窗.bat
├── app/
│   ├── server.js            入口：编排与模式分发
│   ├── control.html         控制台页面
│   ├── assets/              控制中心图标（favicon / 任务栏图标）
│   │   ├── icon.svg         细节版源文件（>=48px 用）
│   │   ├── icon-small.svg   小尺寸简化版源文件（16/24/32px 用，三条弹幕太细会糊）
│   │   ├── icon-master-*.png 1024px 母版，由上面两个 svg 无头渲染得到
│   │   ├── icon.ico         多尺寸图标：16/24/32/48 BMP + 64/128/256 PNG
│   │   └── icon-N.png       各尺寸 PNG（favicon / manifest / 文档配图）
│   ├── danmaku-dib.ps1      弹幕窗启动脚本（参数解析 + 编译 + 启动）
│   ├── DibOverlay.cs        DIB 渲染引擎（C#，纯逻辑）
│   ├── core/                采集与状态内核
│   │   ├── config.js        命令行参数、路径常量、页面注入表达式、配置加载
│   │   ├── state.js         共享状态、日志 ring、落盘
│   │   ├── cdp.js           Edge/Chrome 调试通道（连接、启动、求值）
│   │   ├── protobuf.js      抖音弹幕帧解码（纯函数）
│   │   ├── filter.js        关键词过滤（只剩用户自己加的词）
│   │   ├── text-clean.js    弹幕文本清洗：删表情占位符 [捂脸] 与渲染字体缺字形字符
│   │   ├── collector.js     采集漏斗、弹幕流旁听、主循环（抖音直播）
│   │   ├── collector-drama.js 短剧采集器：CDP 9223 → 预取整集 → 按时间轴调度 → 独立 feed
│   │   ├── parse-drama.js   短剧弹幕解析（纯函数，Wails 响应归一化）
│   │   ├── room-tidy.js     进房自动整理：合成事件关画面弹幕
│   │   ├── page-clean.js    画面清理：注入 <style id="dyget-page-clean"> 隐藏送礼条/特效/顶栏等（四档）
│   │   ├── frame-keepalive.js 帧节拍维持器：注入每帧微动的小元素，稳定小黄鸭补帧输入帧
│   │   ├── rooms.js         常用直播间：收藏落盘，房间号与链接归一
│   │   └── overlay.js       弹幕窗进程起停 + 统计回报
│   └── ui/                  控制台 HTTP 层
│       ├── api.js           路由与状态快照
│       └── http-utils.js    json / readBody
├── package.json             仅放 npm 脚本（零依赖，无 dependencies）
├── tools/
│   ├── pin.ps1              窗口置顶 + 穿透工具
│   ├── launch-drama-debug.ps1 短剧播放器调试启动器（bin/短剧播放器-调试.bat 调用）
│   ├── make-icon.js         从 1024 母版生成全套图标（零依赖，自己解 PNG / 拼 ICO）
│   ├── check-syntax.js      全量 JS 语法检查（app/ 与 tools/ 下所有 .js）
│   ├── test/                单元测试（node:test 内置框架，零依赖）
│   │   └── unit.test.js     parse-drama / config / rooms / protobuf / http-utils / api 校验
│   └── probe/               验证/调试脚本（非日常使用）
│       ├── probe-danmaku.js DOM / 可见性排查（非生产路径）
│       ├── probe-win.ps1    窗口层级验证
│       ├── test-overlay.ps1 覆盖测试
│       ├── test-cooldown.js 上屏冷却的时序验证（三层筛选顺序、落盘、夹紧）
│       └── test-memory.js   长时间运行的内存验证（假时钟灌 40 万条，看窗口表涨不涨）
├── docs/
│   ├── CHANGELOG.md         开发记录（按时间倒序的迭代历史，当前 41 节）
│   ├── TODO-drama-danmaku.md 短剧弹幕接入的分阶段计划与阶段 0 侦察结论
│   ├── TODO-review-fixes.md 2026-12-18 代码评审 19 项问题与四部分修复清单
│   ├── PLAN-control-center.md 控制中心改版评审稿与实施记录
│   ├── TODO-hide-fullscreen-elements.md 画面清理（CSS 隐藏送礼等元素）的设计与实测
│   └── samples/             真实样本（danmaku-sample.json：一集短剧的 Danmaku 响应）
└── README.md                本文件
```

## 数据流

采集端与弹幕窗是**两个独立进程**，通过 `runtime/` 下的文件通信，不直接对话：

- `runtime/state.json` — 每秒覆盖写，整体状态
- `runtime/danmaku.jsonl` — 抖音直播的弹幕，只追加，新弹幕 `{id, ts, u, t, k}`
- `runtime/danmaku-drama.jsonl` — **短剧播放器**的弹幕，独立 feed，只追加，`{id, ts, u, t, k, src:"drama", mt}`
  （`mt` = 该条弹幕在视频时间轴上的毫秒位置 `timeMs`，排障/对时间用）

两套来源**互不串台**：弹幕窗启动时由后端按当前来源传 `-Feed` 参数（`danmaku-dib.ps1 -Feed <路径>`），
抖音读 `danmaku.jsonl`，短剧读 `danmaku-drama.jsonl`。同一时刻只跑一个来源（顶栏分段控件切换）。

配置都在 `runtime/` 下，删掉就回默认值：`overlay-config.json`（区域/字号/透明度）、
`keyword-filter.json`（关键词，**两套来源共用**）、`danmaku-config.json`（抖音上屏冷却）、
`room-tidy-config.json`（进房自动整理）、
`page-clean-config.json`（画面清理档位，默认 `{"preset":1,"fullscreenOnly":false}`）、
`rooms.json`（常用直播间）、
`source-config.json`（当前来源 `{"source":"douyin"|"drama"}`，默认 `douyin`）、
`drama-config.json`（短剧过滤：`{cooldown, scope, dedup, earlyMs}`）。

弹幕来源：

- **抖音直播**（默认）：CDP 旁听页面里播放器建的 WebSocket 弹幕流（protobuf 解码，只留
  `WebcastChatMessage`）。不读网页 DOM —— 聊天面板收起、F11 全屏都会让 DOM 节点消失。
  断流时状态停在「等待弹幕流」，不猜别的地方。
- **短剧播放器**：CDP 调页面里的 Wails 绑定 `window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)`
  → JSON 明文，按 64 秒分桶；整集预取后按 `video.currentTime` 调度写入独立 feed。详见下节。

控制台从 `/api/state` 拉状态；弹幕窗每 3 秒写 `runtime/overlay-stats.json` 回报屏上条数/队列/丢弃数。
弹幕窗的 `overlay-stats.json` 与读取的 `overlay-config.json` 跟 `-Feed` 同目录：用
`--runtime runtime/test-xxx` 起隔离实例时，弹幕窗只写 `runtime/test-xxx/` 下的那份，不碰生产文件。
`--runtime` 相对路径按项目根解析，也可以直接传绝对路径（如 `--runtime D:\tmp\test`）。
弹幕窗启动时设置 Per-Monitor DPI 感知（`SetProcessDpiAwarenessContext`），高缩放下按物理像素绘制；
它是单窗口覆盖层，只覆盖主屏（多屏时副屏不显示弹幕）。

## 短剧播放器来源

另一个桌面软件「短剧播放器」（Go + Wails + WebView2）也有同样问题：弹幕是视频流之外的动态内容，
小黄鸭补帧时会干扰画面。采集端把它的弹幕接进同一套弹幕窗，画面里用 CSS 藏掉它自带的 DOM 弹幕。

**前置：带调试端口启动播放器**

弹幕数据只能通过 WebView2 的 CDP 调试端口（9223）读。双击 `bin/短剧播放器-调试.bat`
（内部是 `tools/launch-drama-debug.ps1`）：检测 9223 是否在线、找到 `短剧播放器.exe`
（记住上次路径 / 桌面搜索）、带 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`
启动。如果播放器本来在运行但没开端口，脚本会询问后重启一次。

> 注意：不要用 `Start-Process` / 脚本后台直接拉起播放器 —— 它会被连带回收（WebView2 `ProcessFailed`）。
> 必须像用户双击那样启动：脚本用 `explorer.exe "<exe>"` 外壳拉起，环境变量由当前进程与用户级同时提供。

**数据接口（实测）**

页面里 `window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)` 返回
`{ items: [{id, userId, text, timeMs, color, likeCount, liked, showDigg, showAddOne}], nextMs }`：

- 按 **64 秒分桶**：`bucket = floor(fromMs / 64000) * 64000`，返回该桶内条目与 `nextMs = bucket + 64000`
- `timeMs` 是相对视频起点的毫秒数，可直接做时间轴对齐
- `seriesId / videoId` 从页面 `location.hash` 的 `#/play/<seriesId>/<videoId>` 取
- 页面有 2 个 `<video>`（预加载下一集），主播放器是 `video[0]`

**采集与调度（`app/core/collector-drama.js`）**

1. 每 200ms 经 CDP 读页面：`location.hash` 的 `seriesId/videoId` + 主 `<video>` 的 `currentTime/paused/rate`
2. 换集 / 首次进入 → 从 `fromMs=0` 起按 `nextMs` 翻桶**预取整集**到内存（按 `id` 去重、按 `timeMs` 排序）
3. 按 `currentTime` 推进游标：`timeMs <= currentTime*1000 + earlyMs` 的条目写入 feed
   （`earlyMs` 默认 250ms，抵消弹幕窗轮询/入队延迟）
4. **暂停**：游标不动，弹幕停走；**拖动**：`currentTime` 与预期偏差超过 1.5 秒就重定位游标
   （只往后播，不回放拖动前积压的旧弹幕）；**切集**：清空重来
5. 自带弹幕：每 2 秒幂等注入 `<style id="dyget-drama-hide">.dm-layer{display:none!important}</style>`，
   切集/刷新后自动补回（页面 `-keep-danmaku` 时不隐藏）

**过滤差异（`runtime/drama-config.json`）**

短剧是点播历史弹幕，没有直播那种「重连补发」，重复率高。所以短剧来源**默认关闭** 0.7 秒去重与上屏冷却
（`dedup:false, cooldown:0`），只保留关键词过滤（共用 `keyword-filter.json`）。
需要时可在控制中心勾「去重」或调冷却滑块，按来源分别保存。

**控制中心**

顶栏「弹幕来源」分段控件：`抖音直播` / `短剧播放器`。切换会停掉当前抓取并关闭弹幕窗（feed 不同，弹幕窗需按新来源的
`-Feed` 重启）；短剧模式下整卡隐藏抖音专属的区块（常用直播间 / 直播页整理），并把短剧信息并入对应卡片：
运行状态卡折叠详情里显示剧集名、播放进度、短剧连接、自带弹幕隐藏状态、上屏延迟，漏斗改读短剧漏斗（去重 / 冷却 / 关键词 / 跳过）。

短剧模式的接口差异：`/api/start` 检查 9223 是否在线；`/api/danmaku/config` 改的是 `drama-config.json`；
`/api/open-browser`（打开抖音浏览器）在短剧模式下直接拒绝，并提示先切回「抖音直播」。

**已知限制**

- 依赖播放器内部的 Wails 绑定 `Danmaku` 与 9223 调试端口，客户端更新可能改接口；解析失败会在 `state.note` 与日志里报错，不静默
- 仅本地自用，不录制不转发
- 小黄鸭请用**窗口捕获模式**捕获短剧播放器（不要整屏），这样补帧只作用于干净画面
- 短剧弹幕接口分桶行为随客户端版本可能变化；若整集预取数异常，先用 `node app/server.js --dramatest` 自检

## 弹幕上屏前的筛选

`collector.pushText()` 是唯一入口（短剧走 `collector-drama.pushDramaItem()`，共用同一套清洗），顺序不能随便换（改了要看漏斗数字有没有错位）：

| 顺序 | 这一层 | 作用 | 漏斗字段 |
|---|---|---|---|
| 0 | 文本清洗 | 删表情占位符（`[捂脸]`、`[流泪]` 等，抖音协议里表情只是文本占位符、不带图片）与渲染字体缺字形的字符（emoji 等，屏幕上会变成口口口口），保留其余文字；清洗后为空则整条丢弃 | `emoji` |
| 1 | 防补发 | 700ms 内同一个人同一句话只算一条。抖音重连会重放最近几条弹幕，这层永远开着 | `dup` |
| 2 | 关键词 | 用户自己加的词，命中就不上屏（`runtime/keyword-filter.json`） | `kw` |
| 3 | 上屏冷却 | 同一句话在 `cooldown` 秒内只上一次屏（`runtime/danmaku-config.json`），0 = 关 | `cool` |

文本清洗由 `app/core/text-clean.js` 完成：占位符按 `\[[^\[\]\s]{1,8}\]` 删除；缺字形字符用
`msyhbd.ttc`（渲染端 `DibOverlay.cs` 用的 Microsoft YaHei Bold）的 cmap 表精确判断，没有字形的码点删掉。
控制中心漏斗里对应显示为「表情」丢条数。

关键词放在冷却**前面**：关键词是「不允许上屏」，冷却只管「本来要上屏的重复内容」，
反过来会把关键词的命中数吃掉，用户看到「过滤 0 条」会以为关键词没生效。

冷却的两个作用范围：

- `scope: "user"`（默认）—— 同一个人重复刷同一句才挡，误伤最小
- `scope: "all"` —— 不管谁说的，同一句话在冷却期内只上一次屏，专门治满屏「666」

接口：`POST /api/danmaku/config` `{cooldown: 0..30, scope: "user"|"all"}`，两个字段都可单独改。
判定在采集侧，改完立刻生效，不用重启弹幕窗。

## 进房自动整理（只关画面弹幕）

抖音网页直播间每次进房画面弹幕都会重置为开着。`app/core/room-tidy.js`
在换房时（采集端发现 URL 变化，且 URL 是直播间）自动关掉画面弹幕（等同按 B）：
合成 hover `[data-e2e="danmaku-setting-icon"]` 唤起面板 → 点 `[data-e2e="danmaku-switch"]` 的开关 →
合成 leave 收面板。2026-12-16 起一键整理不再打开「屏蔽礼物特效」，只关画面弹幕；
礼物相关元素由下一节「画面清理」的 CSS 隐藏。

全程只用页面内 `MouseEvent` / `PointerEvent` 合成事件，不依赖 CDP 真实鼠标、坐标或滚动。
开关状态不看哈希 class（旧类名 `SpsbqNUm` 已随抖音改版消失）：按圆点在轨道里的几何位置判开/关，
再用轨道底色做交叉校验；画面弹幕另校验 `.CanvasDanmakuPlugin canvas` 是否还在。
开关只合成点一次，点完轮询等状态到位，不会补点第二下把 toggle 点回去；
单独回报 `done / already / failed`（失败原因写进日志，不假装成功），失败不影响抓弹幕。

控制中心「直播页整理」卡里只有「进房自动整理」勾选（默认开，配置在 `runtime/room-tidy-config.json`），不再有一键整理按钮；
接口保留 `POST /api/room/tidy`（手动触发）与 `POST /api/room/tidy/config {auto}`，结果在 `/api/state` 的 `roomTidy` 字段。

## 画面清理（四档 CSS 隐藏）

在 H 全屏 / 窗口模式下，直播页还有一层身份不明的绝对定位覆盖层（送礼条、礼物特效、顶栏等）。
`app/core/page-clean.js` 往页面 `<head>` 注入一个 `<style id="dyget-page-clean">`，只用 CSS
`display:none` 把它们藏掉（不删节点、不拦接口、不改 React 状态，所以不影响播放与一键整理）。
一键整理不再操作「屏蔽礼物特效」开关后，礼物特效 / 横幅 / 面板 / 送礼条都由这里的 CSS 负责
（只藏不上屏，礼物动画的 JS/canvas 可能仍在跑）。

| 档位 | 名称 | 隐藏内容 |
|---|---|---|
| 0 | 关 | 不注入；已有 style 会被移除 |
| **1（默认）** | 礼物相关 | `#GiftTrayLayout`、`#GiftEffectLayout`、`#GiftMenuLayout`、`.douyin-player-controls .OperatingBarPluginContainer`、`#BottomLayout`、`#RightBackgroundLayout`（右侧边栏：聊天区 / 观众榜 / 输入框，窗口模式与 H 全屏同一容器） |
| 2 | + 娱乐信息 | 第 1 档 + `.douyin-player-top-bar`、`#LikeLayout`、`#WaterMarkLayout` |
| 3 | + 互动挂件 | 第 2 档 + `#ShortTouchLayout`、`#EcmoCardLayout`、`#TipsLayout`、`#LinkMicLayout`、`#LinkMicBackgroundLayout`、`#LinkMicAnimationLayout` |

- 选择器只用稳定锚点（带 id 的覆盖层 + 语义类名）；**禁止**使用抖音哈希类名，也**不要**隐藏
  `.douyin-player-controls` / `.douyin-player-controls-inner`（退出全屏、设置入口、一键整理都靠它）。
- 全局生效（不区分 H 全屏）；`fullscreenOnly: true` 时选择器会加 `body.xgplayer-fullscreen-parent ` 前缀（预留，未在 UI 暴露）。
- 采集端 `connectTo` 连上就立即注入；主循环每 2 秒幂等补注一次（内容被冲掉/改坏会自动修复），
  换房、刷新后 ≤2 秒恢复。档位为 0 时只确认没有残留 style。
- 控制中心「直播页整理」卡里「画面清理」四档 chips（状态在运行状态卡的展开详情里）；接口 `POST /api/page-clean {preset: 0..3}`（非法值回退当前档位，不报错），
  状态在 `/api/state` 的 `pageClean` 字段；配置落盘 `runtime/page-clean-config.json`，旧格式（非数字 `preset`）回退默认第 1 档并重写。
- 局限：主播烧录进视频流的贴片/文字去不掉；隐藏 `#BottomLayout` 会让窗口模式视频高度 +88px（实测 1360×732 → 1360×820），H 全屏下 `#BottomLayout` 高度本来就是 0。
- 右侧边栏 `#RightBackgroundLayout`（402px）是 `#ContainerBackgroundLayout` 横向 flex 的子项，隐藏后左侧 `#LeftBackgroundLayout` 自动撑满（实测 1510→1912，视频 1920×1080 等比完整显示）；窗口模式与 H 全屏是同一容器，无需前缀区分。聊天区 DOM 只是不显示、页面仍在接收消息，不影响 WebSocket 旁听采集。

## 帧节拍维持器（稳定补帧帧数）

小黄鸭（Lossless Scaling）补帧时，直播页里只有视频层在变；DWM 合成器在画面没有其他变化时会合并／偷懒提交，视频层又可能走硬件直通（MPO），于是小黄鸭看到的原始帧在 48~50 抖动（补帧 96~100 跳动）。此前在后台挂一个持续刷新的网页（或开着诊断）就能稳定到 60/120，原因只是那个页面在每帧制造新的合成 damage。

`app/core/frame-keepalive.js` 把这件事内置了：

- 往直播页注入一个 2×2 像素、透明、`pointer-events:none` 的 fixed 元素 `#dyget-frame-beat`，用 `requestAnimationFrame` 每帧翻转亚像素位移与极低透明度（0.004↔0.006），保证合成器每帧都有新画面提交。
- 幂等：元素在且 rAF 还在跑时直接返回 `present`，不重建循环；`connectTo` 连上即注入，主循环每 2 秒补注一次，换房 / 刷新后自动恢复。
- 默认开启；采集端加 `--no-frame-beat` 可关闭（`config.FRAME_BEAT`）。状态记在 `runtime.frameBeat`。

## 常用直播间（快速链接）

控制中心顶栏下方「常用直播间」卡收藏常看的主播（仅抖音来源显示），点条目就在**抓弹幕浏览器里原地切房**，不新开窗口/标签。
收藏落盘 `runtime/rooms.json`（`{rooms:[{room, anchor, url, addedAt}]}`，最多 30 个，删掉文件即清空）。

**为什么不能用普通 `<a href>`**：面板自己跑在 `ui-profile` 的 Edge `--app` 窗口里，和抓弹幕用的调试浏览器
（`edge-profile-9222`，端口 9222）不是同一个实例。普通链接只会在面板浏览器里打开，或者把面板自己导航走
（触发 `pagehide` 一键退出），采集端根本看不到。

实现：

- 快速链接统一走后端 `POST /api/open-room {room}`：浏览器没开就以该直播间地址直接启动（`launchBrowser(url)`）；
  已开就优先复用采集端当前连着的标签页（否则 `pickPage()`），`Page.navigate` 原地切房 + 置前，不开新标签/新窗口，
  采集连接与弹幕流跟着同一个 target 走，换房后进房自动整理照常触发。
- `/api/open-browser`、`/api/open-room` 经 `queueBrowser()` 串行：手点「打开抖音」和快速链接同时到达也只起一个浏览器，
  并按请求先后落地，后到的意图生效。
- 双击 `控制中心.bat` 只打开控制面板，不再自动拉起抓弹幕浏览器，也没有「启动间」概念。
- 收藏接口：`POST /api/rooms/add {input | current}`、`POST /api/rooms/remove {room}`；列表在 `/api/state` 的 `rooms` 字段。
- 手动添加只认 6 位以上数字房间号或 `*.douyin.com` 直播间链接，统一归一成 `https://live.douyin.com/<房间号>`；
  其他域名、短链一律拒绝。「收藏当前」取采集状态的 `state.room / state.anchor`，所以要先点「开始抓弹幕」再收藏；
  手动添加只有房间号的收藏，进过一次后采集端会自动把主播名补上（`rooms.learnAnchor`）。

## 开发命令

```bash
node app/server.js --wstest 8        # 旁听 8 秒弹幕流，验证 protobuf 还能解码
node app/server.js --dramatest       # 短剧弹幕预取自检（需要 9223）
node --check app/core/collector.js   # 单文件语法检查
node app/server.js --ui --ui-port 8799 --runtime runtime/test-xxx   # 隔离测试实例，不碰生产 runtime/

npm test                             # 单元测试（node --test tools/test/unit.test.js，零依赖）
npm run check                        # 全量 JS 语法检查（tools/check-syntax.js）
npm run probe:cooldown               # 上屏冷却时序探针（约 6 秒，临时目录跑完自动删）
npm run probe:memory                 # 长时间驻留内存探针（假时钟 40 万条，约 2 秒）
```

测试/探针默认把 runtime 指到系统临时目录（`os.tmpdir()`），跑完自动删除，不会碰 `danmaku-overlay/runtime/`。
`npm test` 只覆盖不依赖网络与浏览器的纯逻辑（解析、夹紧、输入归一、请求体读取、Host/Origin 校验）；
采集/渲染的真实链路仍靠 `--wstest` / `--dramatest` / 隔离实例人工验证。

修改 `server.js` 或任一 core 模块后，**已在跑的控制端必须关掉重开**，否则页面和接口还是旧的。

### 本地 HTTP 接口的访问限制

控制台只监听 `127.0.0.1`，并额外校验 `Host` 与 `Origin`，防止别的网页在后台偷调接口：

- `Host` 只接受 `127.0.0.1` / `localhost` / `[::1]`（IPv6 必须带方括号），且端口必须等于当前 `--ui-port`（默认 8787），
  否则一律 403（防 DNS rebinding）。
- 非 GET/HEAD 请求必须带同源 `Origin`（`http://127.0.0.1:<端口>` 或 `http://localhost:<端口>`）；
  `Origin: null`、空值或别的站点都 403。不带 `Origin` 的 curl / 脚本调用照常放行。
- POST 请求体上限 4096 字节，超过返回 413（不再挂起）；JSON 解析失败按 `{}` 处理。

## 换图标

控制中心是 Edge 的 `--app` 窗口，**任务栏图标取自页面 favicon**（`/favicon.ico` → `app/assets/icon.ico`）。
所以改图标不用碰浏览器，改 `control.html` 引用的那套文件就行。

源文件两份：`icon.svg`（细节版，>=48px）和 `icon-small.svg`（小尺寸简化版，16/24/32px）。
16px 只有 16 个像素，细节版三条弹幕之间的缝隙不到 1px，直接缩会糊成一坨，所以小尺寸单独出图。
改了 svg 之后重出全套：

```bash
# 1) 无头 Edge 把 svg 渲染成 1024 母版（--force-device-scale-factor=1 必须加，
#    否则系统 150% 缩放会把画面放大 1.5 倍、截出来是放大的局部）
"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe" --headless=new \
  --force-device-scale-factor=1 --default-background-color=00000000 \
  --window-size=1024,1024 --screenshot=app/assets/icon-master-big.png file:///.../icon.svg

# 2) 缩放出各尺寸 + 拼 ICO（零依赖，不装 sharp/PIL）
node tools/make-icon.js app/assets/icon-master-big.png app/assets app/assets/icon-master-small.png
```

`make-icon.js` 自己解 PNG（zlib inflate + 反滤波）、做预乘 alpha 的面积平均降采样、拼多尺寸 ICO
（<=48 用 BMP 条目，>=64 用 PNG 条目）。

## 编码约束（重要）

这个项目跑在中文 Windows 的 cmd / PowerShell 5.1 上，编码踩过坑，改动时注意：

| 文件类型 | 编码 | 换行 | 原因 |
|---|---|---|---|
| `*.bat` | GBK（代码页 936） | CRLF | cmd 按字节偏移定位，LF + 中文会把行切断；不能用编辑器直接改，用脚本按 gbk 读写 |
| `*.ps1`、`*.cs` | UTF-8 **带 BOM** | CRLF | PS 5.1 读无 BOM 的 UTF-8 按 GBK 解释，中文变乱码；C# 源码里的中文/省略号也会坏 |
| `*.js`、`*.html`、`*.md` | UTF-8（无 BOM） | CRLF | Node / 浏览器按 UTF-8 读 |
| `*.vbs` | ASCII（纯英文） | CRLF | wscript 按系统代码页（GBK）读文件，写中文会随代码页变乱码；这个文件只放启动逻辑，注释一律英文 |

根目录 `.gitattributes` 里配了 `*.bat text eol=crlf`，防止 bat 被写成 LF。

## 环境敏感点

- `danmaku-dib.ps1` 需要一个**有控制台**的环境。控制端若完全没有控制台（`CREATE_NO_WINDOW`），
  弹幕窗的 powershell 会以代码 5 静默退出；只要继承到任一控制台（哪怕窗口不可见）就正常。
  所以不要用「无控制台」的方式起控制端。
- 根目录 `控制中心.bat` 通过 `start-bg.vbs`（ShellExecute + SW_HIDE）把控制端放进一个
  **窗口不可见、但确实存在**的控制台：bat 秒退、黑窗口自己关掉，日志在 `runtime/server.log`。
  不能用 `start /B`（和本窗口共用控制台，node 活着窗口就关不掉，关窗口会连带杀掉 node），
  也不能彻底不要控制台（见上一条）。VBS 起不来时脚本自动退回 `start /B`，功能不受影响。
  重复双击靠 `netstat` 检测 8787 端口，不会起第二个服务；服务用控制网页的「一键全部退出」或关掉面板窗口关闭。
- protobuf 字段号是抖音的实现细节，哪天改了要用 `--wstest` 第一时间发现；解不出就空着，
  控制台会停在「等待弹幕流」。现在没有 DOM 兜底了，字段号对不上就是零弹幕。
- 调试时不要删正在被弹幕层读取的 `runtime/danmaku.jsonl`，否则读文件异常会关掉窗口（脚本已有 try/catch 兜底，但仍应避免）。
- 短剧播放器必须用 `explorer.exe "<exe>"` 外壳启动（`bin/短剧播放器-调试.bat` 已这样做）；直接 `Start-Process` /
  子进程拉起的播放器会随父进程结束被 WebView2 连带回收（`ProcessFailed`，9223 掉线）。
- 弹幕窗需要「有控制台」的父环境（见第一条）；高 DPI 缩放下按物理像素绘制，但只覆盖主屏。
