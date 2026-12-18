# TODO：隐藏 H 全屏下的送礼等画面元素

- 状态：**已完成（2026-12-15）**，用户已确认并开发落地，实测通过
- 后续变化（2026-12-16，详见 CHANGELOG 第三十一 / 三十二节）：一键整理移除了「开屏蔽礼物特效」，只保留关画面弹幕
  （`[data-e2e="gift-setting"]` / `[data-e2e="effect-switch"]` 不再被使用）；礼物特效 / 横幅 / 面板 / 送礼条
  现在全部由本功能（画面清理 CSS）隐藏。下文第 2、3、8 节里关于「保留屏蔽礼物特效开关」的表述已按现状标注。
- 日期：2026-12-15
- 默认档位：**第 1 档 · 礼物相关**（用户已定）
- 用户确认：**全局生效**（`fullscreenOnly: false`）、**控制中心做四档 UI 切换**、**保留「屏蔽礼物特效」开关**
- 分析环境：调试端口 `127.0.0.1:9222`，Edge 159，直播间 `live.douyin.com/504448096643`，H 全屏 1920×1080
- 关联模块：`app/core/config.js`、`app/core/collector.js`、`app/core/room-tidy.js`（只读依赖，不改）、`app/ui/api.js`、`app/control.html`

---

## 1. 目标

在 H（网页全屏）下隐藏直播页的送礼类元素，让补帧工具只看到干净画面，同时：

- 视频区域保持 `0,0,1920,1080` 不变；
- 不破坏「一键整理直播间」（它依赖 `[data-e2e="danmaku-setting-icon"]` 的合成事件；开发当时还会用 `[data-e2e="gift-setting"]`，该开关已于 2026-12-16 移出一键整理）；
- 不改抖音页面业务逻辑（不删节点、不拦接口），只用 CSS 隐藏；
- 默认第 1 档，控制中心可切换档位（见待确认项）。

---

## 2. 已实测事实（2026-12-15）

### 2.1 H 全屏状态

- H 是 xgplayer 的「网页全屏」：`body` 带 `xgplayer-fullscreen-parent`；播放器容器带 `__playerIsFull __fullScreenOrTheaterOn`。
- 覆盖层都是 `.douyin-player` 下**带稳定 id** 的绝对定位层；抖音类名是哈希的，**不能**写进选择器。
- H 全屏时 `body` 带 `xgplayer-fullscreen-parent`；若做「仅 H 全屏生效」，用它给选择器加前缀（实现时需顺带确认窗口模式下该类名不存在）。

### 2.2 元素清单（第 1 档）

| key | 选择器 | 说明 | 「屏蔽礼物特效」开启时（2026-12-15 实测条件） |
| --- | --- | --- | --- |
| `gift-effect` | `#GiftEffectLayout` | 礼物特效层，z=10；内含 `GiftEffectPlugin` / `EffectPlugin` | 为空；45 秒内 292 条 `WebcastGiftMessage` 下无内容 |
| `gift-tray` | `#GiftTrayLayout` | 礼物横幅/连击条，z=101；内含 `GiftTrayPlugin`（空白期宽 0）以及全屏 `canvas#alpha-player-canvas`（包装层 z=1000） | 为空；**临时关掉开关后立刻出现 DOM 内容**（测试后已恢复为开） |
| `gift-menu` | `#GiftMenuLayout` | 送礼面板，z=102 | 默认空 |
| `gift-bar` | `.douyin-player-controls .OperatingBarPluginContainer` | **全屏底部送礼条**，88px 高：`[data-e2e="gifts-container"]` 里 20 个礼物项（人气票/小心心/大啤酒/…/嘉年华）+ `#giftPanelEntrance`「更多」 | 一直存在，唤出控制条时可见 |
| `bottom-layout` | `#BottomLayout` | 窗口模式下的底部送礼条；**H 全屏时高度为 0**，送礼条挪进了 `.douyin-player-controls` | 同 `gift-bar` |
| `right-sidebar` | `#RightBackgroundLayout` | 右侧边栏（聊天区 / 观众榜 / 输入框），402px；2026-12-18 加入第 1 档，隐藏后左侧播放器自动撑满（窗口模式与 H 全屏同一容器） | 不受开关控制，靠 CSS |

结论：`#GiftEffectLayout` + `#GiftTrayLayout` 受「屏蔽礼物特效」开关控制；`#GiftMenuLayout`、全屏送礼条不受它控制。CSS 隐藏两者都覆盖，并且能兜住换房/刷新后开关被重置的空档。（2026-12-16 起该开关不再由一键整理自动打开，礼物相关元素全部靠本功能的 CSS 隐藏。）

### 2.3 一键整理依赖（不可破坏）

- `[data-e2e="gift-setting"]`、`[data-e2e="danmaku-setting-icon"]` 都在 `.douyin-player-controls-inner` 内。
- 只隐藏 `.OperatingBarPluginContainer` 后，两者仍可见、可合成 hover/click（已实测：`display:flex` / `block`，坐标正常）。
- **禁止**隐藏 `.douyin-player-controls` 或 `.douyin-player-controls-inner`（会连带藏掉播放/退出全屏/设置按钮，并破坏一键整理）。

### 2.4 临时注入 CSS 验证结果（样式已撤回，页面已复原）

- 第 1 档 CSS 生效后：全屏底部送礼条 `display:none`，视频仍为 `0,0,1920,1080`，控制条内层（`controls-inner`）仍在。
- 追加第 2 档（`.douyin-player-top-bar`、`#LikeLayout`、`#WaterMarkLayout`）也生效（本次**不默认启用**，仅预留档位）。
- 隐藏 `#GiftTrayLayout` 会连同 `canvas#alpha-player-canvas` 一起隐藏，无副作用。

### 2.5 不在处理范围

- 主播烧录进视频流里的贴片/文字（如「芒瓜邀请码」「耳机 VGN周听」等）属于视频内容，CSS 无法隐藏。
- 第 2 档元素（顶栏 `.douyin-player-top-bar` 50px、点赞飘心 `#LikeLayout` z=3、水印 `#WaterMarkLayout` z=13）与第 3 档元素（`#ShortTouchLayout`、`#EcmoCardLayout`、`#TipsLayout`、`#LinkMicLayout`、`#LinkMicBackgroundLayout`、`#LinkMicAnimationLayout`）本期不做默认行为，只在预设表里预留。

---

## 3. 默认范围：第 1 档 CSS

```css
#GiftTrayLayout,
#GiftEffectLayout,
#GiftMenuLayout,
.douyin-player-controls .OperatingBarPluginContainer,
#BottomLayout {
  display: none !important;
}
```

说明：

- 这些层全是绝对定位覆盖层，`display:none` 不会再参与绘制（满足补帧只需「不上屏」）。
- `#BottomLayout` 在 H 全屏下高度本来就是 0；只有在窗口模式下隐藏它才会让视频高度 +88px（实测 1360×732 → 1360×820）。是否希望窗口模式也隐藏，见待确认项。
- 开发当时（2026-12-15）「屏蔽礼物特效」开关还由一键整理自动打开，作为第一道拦截（让播放器不再渲染礼物动画），CSS 负责开关覆盖不到的面板/送礼条。2026-12-16 一键整理移除该开关后，礼物特效 / 横幅 / 面板 / 送礼条全部由这里的 CSS 隐藏（只藏不上屏，礼物动画的 JS/canvas 可能仍在跑）。

---

## 4. 实现方案

### 4.1 总体

- 沿用现有隐藏网页弹幕的思路：往页面 `<head>` 注入一个 `<style id="dyget-page-clean">`，主循环幂等补注。
- 不新增第三方依赖；只监听 `127.0.0.1`；预设只能是枚举值 `0..3`，接口不接受任意 CSS 字符串。

### 4.2 预设表（`page-clean` 模块内常量）

| preset | 名称 | 选择器 |
| --- | --- | --- |
| 0 | 关 | （不注入；若已有 style 则移除） |
| **1（默认）** | 礼物相关 | 上面第 3 节 5 项 |
| 2 | + 娱乐信息 | 第 1 档 + `.douyin-player-top-bar, #LikeLayout, #WaterMarkLayout` |
| 3 | + 互动挂件 | 第 2 档 + `#ShortTouchLayout, #EcmoCardLayout, #TipsLayout, #LinkMicLayout, #LinkMicBackgroundLayout, #LinkMicAnimationLayout` |

- 第 3 档仍**不隐藏** `.douyin-player-controls`（保留退出 H 与设置入口）。
- 「仅 H 全屏生效」的实现方式：给上述每个选择器加前缀 `body.xgplayer-fullscreen-parent `（配置项，见待确认项 1）。

### 4.3 文件落点

1. **`app/core/config.js`**
   - 新增 `PAGE_CLEAN_FILE = path.join(RUNTIME, 'page-clean-config.json')`；
   - `PAGE_CLEAN_PRESETS` / 选择器表、`loadPageCleanCfg()`、`cleanExpr(preset, fullscreenOnly)`；
   - 默认 `{ preset: 1, fullscreenOnly: false }`（`fullscreenOnly` 取值以确认结果为准）。
   - `cleanExpr` 返回页面内 IIFE：`style` 已存在且内容一致则返回 `false`；否则创建/更新并清掉旧内容；preset=0 时删除 style 并返回 `true`。

2. **新 `app/core/page-clean.js`**（风格对齐 `room-tidy.js`）
   - `apply(conn)`：对当前连接执行 `cleanExpr`，幂等；
   - `setPreset(preset)`：校验枚举、落盘、尝试立即应用到 `runtime.conn`，返回 `{ ok, preset, applied, note }`；
   - `snapshot()`：`{ preset, fullscreenOnly, applied, note }`。

3. **`app/core/state.js`**
   - `runtime.pageCleanCfg = cfg.loadPageCleanCfg()`；`savePageCleanCfg()`；导出。

4. **`app/core/collector.js`**
   - `connectTo()` 连上后立即 `pageClean.apply(c)`；
   - 主循环中与 `hideExpr` 同一节流窗口（2 秒）幂等调用，换房/刷新/重连后自动补注；
   - 不改弹幕流旁听逻辑。

5. **`app/ui/api.js`**
   - `snapshot()` 加 `pageClean: pageClean.snapshot()`；
   - `POST /api/page-clean`：body `{ preset?, fullscreenOnly? }`，校验后保存并立即应用，返回 `{ ok, note, pageClean }`，控制台打一行日志；
   - 参数非法时回退当前值或默认值 1，不报 500。

6. **`app/control.html`**
   - 顶部 `.row`（`tidy-auto` 那一行附近）或 `section` 内新增「画面清理」chips：`关 / 第1档·礼物 / 第2档·+信息 / 第3档·+挂件`；
   - 状态格「画面清理」显示当前档位；
   - 启动/轮询 `/api/state` 时回显 `pageClean.preset`；点击 chip 调 `POST /api/page-clean` 并 toast。
   - 文案提示：只影响网页层元素，主播烧录贴片去不掉；一键整理依赖不受影响。

7. **文档**
   - 根 `README.md` 与 `danmaku-overlay/README.md` 补一句功能说明；
   - `danmaku-overlay/docs/CHANGELOG.md` 追加新章节（含选择器来源与实测数据）。

### 4.4 旧配置兼容

- `runtime/page-clean-config.json` 目前残留一份旧格式：`{"preset":"none","items":{...}}`（代码里没有对应实现）。
- 实现时：读到非数字 `preset` 或越界值，一律按默认 `{ preset: 1, fullscreenOnly: false }` 处理并重写文件；不迁移 `items` 字段。

---

## 5. 任务清单

- [x] **T1** config/state：路径、预设表、默认值、加载与保存函数。
- [x] **T2** `core/page-clean.js`：CSS 生成、`cleanExpr`、`apply(conn)` 幂等注入/移除、`setPreset`、`snapshot`。
- [x] **T3** collector 接入：`connectTo` 立即应用 + 主循环 2s 兜底补注。
- [x] **T4** API：`POST /api/page-clean`、`/api/state` 增加 `pageClean`、非法参数回退、日志。
- [x] **T5** control.html：档位 chips、状态格、回显与 toast。
- [x] **T6** 实测（用 9222 真页）：
  - 默认启动 = 第 1 档；H 全屏下底部送礼条/送礼面板不可见，`video` 仍 `0,0,1920,1080`；
  - 在 H 全屏与窗口模式之间切换 H 键，结果符合选定的生效范围；
  - 1→2→3→0→1 即时生效，无需刷新；切房/刷新后 ≤2s 自动补注；
  - 一键整理仍返回 done/already，`gift-setting` / `danmaku-setting-icon` 可点；
  - 旧格式配置文件能回退到默认第 1 档；关掉（0）后页面恢复原样。
- [x] **T7** 文档 + 语法检查（`node --check`）+ 本地提交（不主动 push，除非用户要求）。

---

## 6. 验收标准

1. 首次启动默认 `preset = 1`，页面 `<style id="dyget-page-clean">` 只有一个，内容等于第 1 档 CSS（或带全屏前缀）。
2. H 全屏（1920×1080）下：底部送礼条、送礼面板、礼物横幅/特效层不可见；`video` 矩形保持 `0,0,1920,1080`。
3. 控制中心切换档位立即生效并写入 `runtime/page-clean-config.json`；刷新后保持。
4. 换房 / 页面刷新后 ≤2s 内自动重新注入。
5. 一键整理、开始/停止抓弹幕、弹幕窗、H 键退出全屏均不受影响。
6. 不新增依赖、不访问外网、只响应 `127.0.0.1`。

---

## 7. 风险与注意

- **只认稳定锚点**：ID 和 `.douyin-player-controls` / `.OperatingBarPluginContainer` / `.douyin-player-top-bar` 这类语义类名；禁止使用哈希类名（如 `Wn6sF12t`、`PPcGIai7`）。
- **页面改版**：若抖音改名/改结构，表现是样式失效（元素重新出现），不影响播放；届时用 9222 重新核对选择器并更新预设表。
- **不要碰控制条**：`.douyin-player-controls` / `.douyin-player-controls-inner` 不隐藏，否则一键整理与退出全屏入口一起没。
- **CSS 只解决「不上屏」**：礼物特效/动画的 JS/canvas 可能仍在跑（不绘制但 CPU 还有开销）。开发时「屏蔽礼物特效」开关负责停渲染，2026-12-16 起该开关不再自动处理，只剩 CSS 这一道。
- **窗口模式布局**：隐藏 `#BottomLayout` 会让窗口模式视频高度 +88px（已有实测），确认生效范围时需一起决定。

---

## 8. 用户确认结果（开发前）

1. **生效范围**：**全局生效**（`fullscreenOnly: false`；窗口模式也会藏送礼条，视频高度 +88px）。
2. **控制中心 UI**：按上表做「关 / 第 1 / 2 / 3 档」四档切换（默认第 1 档）。
3. **「屏蔽礼物特效」开关**：开发时保留了它在一键整理里（与 CSS 互补）；**2026-12-16 已随一键整理一起移除**（见 CHANGELOG 第三十二节），礼物相关全部由画面清理 CSS 负责。

## 9. 完成记录（2026-12-15）

- 已完成 T1~T7；用户确认结果见第 8 节。
- 实测：默认第 1 档注入；H 全屏下 5 项 `display:none`、`video` 仍 `0,0,1920,1080`；1→2→3→0→1 即时生效；
  删 style 后约 1.4s 补注、改坏后约 2.2s 修复；一键整理 `already/already` 且按钮可见；旧格式配置自动重写为默认第 1 档；
  面板截图确认四档 chips 与状态格。
- 选择器表、实现说明与实测数据详见 `CHANGELOG.md` 第三十节。
