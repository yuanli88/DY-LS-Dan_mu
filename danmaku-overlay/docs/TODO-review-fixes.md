# TODO · 代码评审问题修复（2026-12-18）

> 来源：2026-12-18 全项目评审（P0~P3 共 19 项）。
> 原则：分四部分，**改完一部分就停下验证并独立 commit**，等用户确认再进入下一部分。
> 每部分验收：`node --check` 全部 JS + 针对性冒烟/探针 + 隔离实例（`--runtime runtime/test-xxx`）不碰生产实例。

## 分组总览

| 部分 | 主题 | 包含条目 | 状态 |
| --- | --- | --- | --- |
| 一 | 启动与来源链路 | #1 启动器 Start-Process、#2 exe 选择按路径长度、#4 `弹幕叠加.bat` 短剧空跑 | [x] |
| 二 | 采集健壮性 | #3 隐藏标签页 2.5s 重连抖动、#5 短剧预取失败不重试、#6 短剧 blocked 计数错源、#19 room-tidy 一次失败永久跳过 | [x] |
| 三 | 渲染与弹幕窗 | #7 弹幕窗 stats/config 不跟 `--runtime`、#8 轨道满时重复光栅化、#13 无 DPI 感知 | [x] |
| 四 | 接口安全与前端细节 | #11 本地 HTTP 无 Origin 校验、#12 readBody 超限挂起、#14 `--runtime` 绝对路径、#15 日志增量对齐漏行、#9 过滤模式无新日志提示、#10 关键词添加失败仍清空输入 | [x] |

---

## 一、启动与来源链路

- [x] **1.1 短剧播放器启动方式改回双击语义**（`tools/launch-drama-debug.ps1:72`）
  - 现状：`Start-Process -FilePath $exe`，与 `CHANGELOG` 第三十五节 / `TODO-drama-danmaku.md` 0.1 记录的
    「必须 `explorer.exe` 方式启动，`Start-Process` 会被 WebView2 `ProcessFailed` 连带回收」矛盾。
  - 改法：用 `explorer.exe $exe` 启动（环境变量继续由当前进程/用户级提供）；若 exe 本身是快捷方式语义也保持兼容。
  - 验收：脚本静态检查 + 启动后 9223 可达（或至少确认启动命令为 explorer 方式）。
- [x] **1.2 播放器候选 exe 选择不看文件大小**（`launch-drama-debug.ps1:48`）
  - 现状：`Sort-Object { $_.Length } -Descending` 排的是路径字符串长度。
  - 改法：按 `LastWriteTime`（或 `(Get-Item $_).Length` 文件大小）降序取最新；文档说明排序依据。
- [x] **1.3 `弹幕叠加.bat` 在短剧来源下不采集**（`bin/弹幕叠加.bat:30`、`app/server.js:87`）
  - 现状：非 `--ui` 分支只跑 `collector.loop()`，短剧来源时它直接睡眠；`collectorDrama.loop()` 只在 `--ui` 分支启动。
  - 改法：非 UI 分支按当前来源只跑对应采集循环（或两者并行并由来源守卫控制），保持抖音老用法不变。
  - 验收：`source=drama` 下非 UI 模式能进入短剧采集分支且不连 9222。

## 二、采集健壮性

- [x] **2.1 隐藏标签页反复重连**（`app/core/collector.js:160-166`）
  - 现状：`visibilityState=hidden` 连续 2 秒即 `reattach()`，`connectTo` 清零 `lastFrameTs`，选回同一隐藏页 → 每 ~2.5s 抖一次。
  - 改法：记住当前已选定页面的 id，`reattach` 后若仍选中同一页且仍 hidden 则延长退避（或仅在存在其他可见候选时才切换），不主动拆掉仍在工作的连接。
  - 验收：构造隐藏页场景下 `reattach` 不再周期性触发；切换可见标签页仍能切过去。
- [x] **2.2 短剧预取失败不重试**（`app/core/collector-drama.js:339-355`）
  - 现状：预取抛错只写 `state.note`，`session` 空 `items` 永久保留到切集。
  - 改法：预取失败标记 `session.prefetchFailedAt`，下轮循环在冷却（如 ≥2s）后重新预取；成功后清零。
- [x] **2.3 短剧模式关键词命中数取错源**（`app/ui/api.js:104`）
  - 现状：`filter.blocked` 固定取 `stats.blocked`（抖音侧），应随来源取 `state.blocked`。
  - 改法：`blocked: isDrama ? state.blocked : stats.blocked`（或直接 `state.blocked`，因其已按来源聚合）。
- [x] **2.4 room-tidy 自动整理失败一次后同一 URL 永久跳过**（`app/core/room-tidy.js:341-350`）
  - 现状：`lastTidyUrl` 在 `tidy()` 前就置位，等控制栏超时失败后同 URL 不再重试。
  - 改法：仅在 `tidy` 返回 `ok`（或非超时类失败）时保留 `lastTidyUrl`，失败时清零并允许按退避重试。

## 三、渲染与弹幕窗

- [x] **3.1 弹幕窗 stats/config 路径不跟 `--runtime`**（`app/danmaku-dib.ps1:37-39`、`app/core/overlay.js`）
  - 现状：`statsFile`、`cfgFile` 写死 `runtime\`，隔离实例 `--runtime runtime/test-xxx` 会覆盖生产文件。
  - 改法：从 `-Feed` 的目录派生 `overlay-stats.json` / `overlay-config.json` 所在目录（或新增 `-Runtime` 参数由 `overlay.js` 传入）。
- [x] **3.2 轨道满时重复光栅化**（`app/DibOverlay.cs:350-378`）
  - 现状：`AddBubble` 先 `MakeTile` 再 `FreeLane`，满轨时图块白做并每 70ms 重来。
  - 改法：先用估算宽度/队列首条文本判有无可用轨道（`FreeLane` 前置），有轨道才 `MakeTile`；注意截断宽度依赖测量，可先粗判 `laneLast` 与 `maxW` 再精排。
- [x] **3.3 无明显 DPI 感知**（`app/DibOverlay.cs:153-154`）
  - 现状：`GetSystemMetrics` 拿逻辑分辨率，缩放屏上文字发虚、窗口被拉伸；只覆盖主屏。
  - 改法：启动时调用 `SetProcessDpiAwarenessContext`（或 `SetProcessDPIAware`）做 Per-Monitor V2 / System Aware；在 README 已知限制注明仅主屏。
  - 验收：`-Demo` 启动不崩，`-Stats` 输出分辨率与物理屏一致；高缩放下人工可读（至少文档说明）。

## 四、接口安全与前端细节

- [x] **4.1 本地 HTTP 无 Origin/Host 校验**（`app/ui/api.js:204-519`）
  - 现状：任意网页可 `no-cors` POST 触发无体操作（stop/shutdown/filter clear）。
  - 改法：对非 GET 请求校验 `Origin`（允许空、`http://127.0.0.1:8787`、`http://localhost:8787`）；校验 `Host` 为 `127.0.0.1:8787`/`localhost:8787`，不符回 403。
- [x] **4.2 `readBody` 超 4KB 挂起**（`app/ui/http-utils.js:14-17`）
  - 现状：超长直接 `req.destroy()` 不 resolve。
  - 改法：超限 reject `{status:413}`，路由层捕获回 413 JSON；正常解析失败仍回 `{}`。
- [x] **4.3 `--runtime` 不支持绝对路径**（`app/core/config.js:20`）
  - 现状：`path.join(ROOT, opt('runtime','runtime'))` 拼坏绝对路径。
  - 改法：`path.resolve(ROOT, opt('runtime', 'runtime'))`。
- [x] **4.4 日志增量对齐遇重复末行漏行**（`app/control.html:901`）
  - 现状：`lastIndexOf(prevLast)` 锚到最靠后的重复项，中间新行被跳过。
  - 改法：用末 2~3 行的窗口匹配（或后端带递增序号的环形日志）确定增量起点。
- [x] **4.5 日志「仅看错误」且未跟随时无新日志提示**（`app/control.html:928`）
  - 现状：`else if (!logFilterErr) setLogPending(...)`，过滤模式下不累积提示。
  - 改法：过滤模式下对新增的、可见（错误类）行也累积 pending。
- [x] **4.6 关键词添加失败仍清空输入框**（`app/control.html:1135-1142`）
  - 现状：`addKeyword` 不看 `j.ok` 直接清空。
  - 改法：仅 `j && j.ok` 时清空。

---

## 收尾（四部分全部完成后）

- [x] 更新 `danmaku-overlay/README.md`（相关行为/参数变化）与 `docs/CHANGELOG.md` 追加一节（第四十节）
- [x] 修正 `docs/TODO-hide-fullscreen-elements.md` 中已过时的「保留屏蔽礼物特效开关」描述（README / room-tidy / page-clean 注释同步）
- [x] 全量复核：`node --check` 全通过、`test-cooldown.js` 17/0、`test-memory.js` 全通过、隔离实例接口与弹幕窗冒烟通过

## 附：评审遗留 P3（2026-12-18 单独提交）

- [x] 最小自动化测试与脚本入口：`package.json`（零依赖 scripts）+ `tools/check-syntax.js` + `tools/test/unit.test.js`（10 用例）
- [x] 探针临时目录：`test-cooldown.js` / `test-memory.js` 默认用 `os.tmpdir()` 并在退出时删除
- [x] 死代码清理：删 `collector-drama.stop`、`parse-drama.toFeedFields`；`DRAMA_EARLY_MS` 不再导出（保留为 `loadDramaCfg` 默认值）
- [x] 根目录多余空 `runtime/` 目录删除
- [x] 详述见 `docs/CHANGELOG.md` 第四十一节
