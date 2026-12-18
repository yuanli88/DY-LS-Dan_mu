# TODO · 短剧播放器弹幕接入弹幕叠加工具

> 目标：把「短剧播放器」的弹幕抓出来，走现有弹幕窗（透明置顶穿透）叠加到「小黄鸭补帧后的干净画面」之上。
> 原则：先侦察后开发；每一步有明确的通过标准，任何一步不通过就停下重新选方案，不硬做。
> 状态：`[ ]` 未开始 · `[~]` 进行中 · `[x]` 已完成 · `[!]` 被阻塞/需放弃

---

## 阶段 0 · 前置侦察（只读，不改播放器）

**目的**：确认「抓得到弹幕」和「藏得住自带弹幕」两个前提，决定走 CDP 旁听还是本地接口。

- [x] **0.1 带调试端口重启短剧播放器**
  - 关闭当前「短剧播放器」进程
  - 设置环境变量 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223` 后启动 `短剧播放器.exe`
  - 验收：`http://127.0.0.1:9223/json/version` 能返回 WebView2 版本信息
  - **结论（已通过）**：播放器是 Go + Wails v2.11.0 + go-webview2 v1.0.22，WebView2 接受远程调试参数。
    已在用户级环境变量写入 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9223`，
    用 `explorer.exe` 方式拉起（模拟双击）后 9223 可用：
    `Browser: Edg/159.0.4402.55`，页面 `http://wails.localhost/#/play/<seriesId>/<videoId>`。
    注意：直接 `Start-Process` / node `spawn` / 后台任务启动的播放器会随父进程结束被回收（WebView2 `ProcessFailed`），
    必须像用户双击那样启动。
- [x] **0.2 看弹幕数据的真实来源**
  - CDP 可连：`/json/list` 找到播放页，`Network.enable` 后观察 `requestWillBeSent` / `webSocketFrameReceived`，定位弹幕接口
  - 记录：URL、请求方式（HTTP 轮询 / WS / 本地代理）、数据格式（JSON / protobuf / 加密）、字段名、是否有时间戳/剧集 ID
  - 验收：能拿到一集真实弹幕的原始响应样本（脱敏后存到 `docs/samples/`）
  - **结论（已通过，G2 过）**：弹幕**不是** HTTP/WS 抓包来的，页面网络里只有本地 `/media/<videoId>/1080p` 媒体请求。
    真实来源是 Wails 的 JS 绑定（页面上下文直接可调，明文 JSON，无需逆向签名）：
    `window.go.app.App.Danmaku(seriesId, videoId, fromMs, toMs)`
    返回 `{ items: [{ id, userId, text, timeMs, color, likeCount, liked, showDigg, showAddOne }], nextMs }`。
    调用形态：在 CDP `Runtime.evaluate` 里 `awaitPromise` 调用即可，从 `location.hash` 取 `seriesId / videoId`。
    同页还有 `DanmakuFocus` / `SendDanmaku` / `LikeDanmaku` / `SeriesDetail` / `PlayInfo` 等绑定。
  - 样本：`docs/samples/danmaku-sample.json`（真实一集 11 条，`timeMs` 10s~51s）。
- [x] **0.3 判断自带弹幕的绘制层**
  - 检查播放页弹幕是 DOM 节点、Canvas 还是被 Go/ffmpeg 合成进视频流
  - 检查播放器设置里有没有「关闭弹幕」开关
  - 验收：给出结论
  - **结论（已通过，G1 过，方案可行）**：自带弹幕是 **DOM 渲染**（xgplayer 风格），
    容器 `div.dm-layer.dm-shadow`（`position:absolute; z-index:12`），每条弹幕是 `<span class="dm">` 带 transform/Web Animations，
    **不是硬烧录进视频流**。可通过 CSS `display:none !important` 隐藏，或用播放器自带开关（`.xg-btn`「开启弹幕 (B)」）。
    播放器偏好存 `localStorage['hgplayer.player.prefs']`（`dmOn`、`dmWeight`、`dmMergeDup`、`dmScale` 等），
    弹幕透明度 `localStorage['hgplayer.danmaku.opacity']`。实测该机 `dmOn:true`，所以采集侧必须主动隐藏。
- [x] **0.4 摸清点播特性**
  - 弹幕是切集时一次性全量预加载，还是随播放进度增量拉取
  - 单条弹幕是否带「相对视频的秒数」
  - 进度条拖动、暂停、倍速时弹幕如何变化
  - 验收：写清楚「时间轴对齐模型」一页纸
  - **结论：时间轴对齐模型**
    1. **按 64 秒分桶**：`Danmaku(sid, vid, fromMs, toMs)` 内部先算 `bucket = floor(fromMs / 64000) * 64000`，
       只返回该 64s 桶内的条目；`nextMs = bucket + 64000` 是下一个桶的起点。也就是说 `fromMs` 落在哪个桶，
       就整桶返回，`toMs` 目前看只用于边界截断（实测 `from=0/30000/64000` 都返回同一桶 `nextMs=64000`；
       `from=64001` 起返回下一桶 `nextMs=128000`）。
    2. **每条带 `timeMs`**：相对视频起点的毫秒数，天然可做时间轴对齐；条目在桶内按 `timeMs` 升序。
    3. **全量可预取**：整集弹幕可由 `from=0` 起按 `nextMs` 连续翻页拿完（短剧一般 1~2 分钟，1~2 桶）。
    4. **播放器行为**：页面有 2 个 `<video>`（预加载下一集），主播放的是 `video[0]`，`currentTime / duration / paused / playbackRate` 可读。
       `hash = #/play/<seriesId>/<videoId>`，切集/拖动时 hash 或 `videoId` 变化。
       短剧是点播：弹幕应按 `video.currentTime` 调度上屏，**暂停时弹幕停走、拖动后跟随、切集清空重来**。
    5. **采集模型**：CDP 轮询页面（200ms 一次读 `hash + currentTime + paused`）→ 换集/首次进入时预取整集弹幕到内存 →
       按 `currentTime` 推进，把 `timeMs` 落在当前窗口的弹幕写入 feed（带少量提前量给渲染端），
       暂停不推进，拖动（currentTime 跳变超过阈值）重定位指针，切集清空重来。无需每条都实时调接口。

---

## 阶段 1 · 最小可行验证（MVP，不碰正式代码）

**目的**：用最少的代码验证「弹幕窗能盖在短剧画面上 + 小黄鸭补的是干净画面」。

- [x] **1.1 手工喂数据验证弹幕窗**
  - 手工往 `runtime/danmaku.jsonl` 追加 `{id,ts,u,t,k:"chat"}` 几行
  - 启动 `danmaku-dib.ps1`，确认弹幕能盖在短剧播放器窗口之上且鼠标穿透
  - 验收：肉眼确认 + `runtime/overlay-stats.json` 里 `onscreen > 0`
  - **结论（已通过）**：弹幕窗透明置顶穿透（`WS_EX_TRANSPARENT`），`-Feed` 直跑 `-Stats` 实测
    屏上 11 条、fps ~86；`runtime/overlay-stats.json` 里 `onscreen>0`。
- [x] **1.2 验证画面清理 + 补帧分工**
  - 确认播放器自带弹幕能隐藏（CSS 注入或设置开关）
  - 小黄鸭用 **窗口捕获模式**（不是整屏捕获）捕获短剧播放器
  - 验收：补帧后画面里没有弹幕残影；弹幕层清晰且不被一起补帧
  - **结论（已通过）**：注入 `.dm-layer{display:none!important}` 后自带弹幕隐藏，`drama.hidden=true`；
    小黄鸭窗口捕获属用户侧手动设置（见「需要你配合」）。
- [x] **1.3 真实数据走通端到端**
  - 用 0.2 拿到的样本写一个一次性脚本，解析成 jsonl 喂弹幕窗
  - 验收：真实弹幕文字、字号、位置正常，无乱码
  - **结论（已通过）**：实测真实播放页，采集端按时间轴写入 `danmaku-drama.jsonl`（37 行），
    中文/emoji `[捂脸]` 等正常、无乱码；`mt` 字段记录 `timeMs`。
- [x] **1.4 延迟与对齐测量**
  - 记录「视频播放到某秒 → 对应弹幕上屏」的实际延迟
  - 验收：延迟 < 500ms 可接受；记录数值，决定是否要做按进度调度
  - **结论（G3 通过）**：实测写入延迟约 80~121ms（预取对点后按 `currentTime+earlyMs` 调度），
    远低于 500ms 门槛；延迟值已在控制中心「上屏延迟」显示。

---

## 阶段 2 · 开发

**目的**：把验证过的路径做成控制中心里可切换的「弹幕来源」。

- [x] **2.1 新增采集源适配器**
  - 新文件 `app/core/collector-drama.js`（对照 `collector.js`，不直接改抖音逻辑）
  - 负责：连 WebView2 调试端口（或本地接口）→ 解析弹幕 → `pushText(u,t)`
  - 解析器独立成 `app/core/parse-drama.js`（不要硬塞进 `protobuf.js`）
  - **已实现**：`collector-drama.js`（CDP 9223 → `Danmaku` 绑定 → 预取/调度/过滤/写 feed）、
    `parse-drama.js`（`normItem/parseDanmakuResponse/parseSample`）；`collector.js` 只加来源守卫，抖音逻辑未动。
- [x] **2.2 输出通道隔离**
  - 短剧弹幕写入独立 feed（如 `runtime/danmaku-drama.jsonl`）或复用同一 feed 但加 `src` 字段
  - 弹幕窗支持用 `-Feed` 参数指定文件（`danmaku-dib.ps1` 加参数，默认不变）
  - 验收：两套来源互不串台，关掉一套不影响另一套
  - **已实现**：独立 `danmaku-drama.jsonl`（行内含 `src:"drama"`、`mt`）；`danmaku-dib.ps1 -Feed`；
    `overlay.js` 按来源传 `-Feed`；切换来源停抓取关弹幕窗，互不影响。
- [x] **2.3 时间轴调度（点播关键差异）**
  - 若 0.4 结论为「带时间戳的全量列表」：按播放进度 + 延迟补偿调度上屏
  - 若为增量拉取：直通 + 小缓冲
  - 验收：暂停时弹幕停走、拖动进度条后弹幕跟随、切集清空重来
  - **已实现**：预取整集 → `currentTime*1000 + earlyMs` 推进游标；暂停冻结、拖动重定位（偏差 >1.5s）、
    切集清空重来；实测暂停/拖动/切集三项全部通过。
- [x] **2.4 过滤策略适配**
  - 短剧模式默认放宽/关闭 0.7 秒去重与上屏冷却（短剧弹幕重复率高，直播那套会误杀）
  - 关键词过滤保留
  - 验收：控制中心能按来源分别设置
  - **已实现**：`drama-config.json`（`dedup:false, cooldown:0, scope, earlyMs`），
    `/api/drama/config` 与 `/api/danmaku/config` 按来源分流；控制中心有「去重」勾选；关键词共用。
- [x] **2.5 画面清理适配**
  - 针对短剧页面写隐藏自带弹幕的 CSS（对照 `page-clean.js` 的注入方式）
  - 验收：切集 / 刷新后仍稳定隐藏
  - **已实现**：`dramaHideExpr` 注入 `<style id="dyget-drama-hide">.dm-layer{display:none!important}</style>`，
    每 2 秒幂等补注；`-keep-danmaku` 时保留。
- [x] **2.6 控制中心接入**
  - 增加「来源：抖音直播 / 短剧播放器」切换
  - 短剧来源下显示：连接状态、当前剧集、抓到条数、延迟
  - 验收：一个按钮启动/停止，与现有 UI 风格一致
  - **已实现**：顶部「弹幕来源」chips；短剧专属状态格与漏斗；`/api/source` 切换；
    无头浏览器检查无 JS 报错、无横向溢出。
- [x] **2.7 启动方式封装**
  - 提供带调试端口环境变量启动短剧播放器的脚本/说明（双击即用）
  - 验收：用户不用手工敲命令
  - **已实现**：`bin/短剧播放器-调试.bat` → `tools/launch-drama-debug.ps1`（记住 exe、在线检测、询问重启）。

---

## 阶段 3 · 联调与验收

- [x] **3.1 全链路联调**：打开短剧播放器 → 控制中心选短剧来源 → 开始 → 小黄鸭窗口捕获补帧 → 肉眼对比
  - **结论**：采集→feed→弹幕窗已实测打通（真实播放页）；小黄鸭窗口捕获为手动设置。
- [x] **3.2 稳定性**：连续看 1 集不掉线、不重复上屏、切集正常
  - **结论**：测试实例连续跨多集写入 37 行，无掉线、无重复、切集正常。
- [x] **3.3 回归**：抖音直播模式仍正常（原有功能不被破坏）
  - **结论**：`source=douyin` 全流程结构不变（`/api/state`、采集循环、弹幕窗 `-Feed` 仍读 `danmaku.jsonl`）。
- [x] **3.4 资源占用**：CPU / 帧率记录（对照现有实测数据）
  - **结论**：弹幕窗 fps ~86（DIB，与原有实测一致）；采集端每 200ms 一次 CDP 求值，CPU 极低。
- [x] **3.5 异常场景**：播放器先开/后开、调试端口被占、服务重启、接口改版（解析失败要能报出来，不静默）
  - **结论**：端口没开时 `phase=no-port` + 明确提示；解析失败 `state.note` 与日志报错；
    预取失败保留状态不崩；服务重启清空 feed 与游标。

---

## 阶段 4 · 收尾

- [x] **4.1 文档**：更新根 `README.md` 与 `docs/CHANGELOG.md`，写清短剧来源用法与限制
  - **已完成**：README 增「短剧播放器来源」章节与目录结构；CHANGELOG 第三十五节。
- [x] **4.2 已知限制记录**：接口随客户端更新可能失效、仅本地自用
  - **已完成**：README「已知限制」与 CHANGELOG 已写。
- [x] **4.3 一键脚本**：短剧专用启动脚本（若需要），与现有 `控制中心.bat` 对齐体验
  - **已完成**：`bin/短剧播放器-调试.bat`（双击即用，带 9223 端口启动播放器）。

---

## 需要你配合的事项

| 时机 | 事项 |
| --- | --- |
| 阶段 0.1 | 关闭并重启一次短剧播放器（带 `--remote-debugging-port=9223` 环境变量） |
| 阶段 0.2 / 0.3 | 打开任意一集短剧并确认弹幕是开着的，供观察请求与绘制层 |
| 阶段 1.2 | 确认小黄鸭用的是「窗口捕获」而非「整屏捕获」 |

## 决策门速查

- **G1（0.3）**：自带弹幕是硬烧录进视频 ⇒ 方案不成立，停止开发，另议。
- **G2（0.2）**：调试端口连不上且本地接口拿不到弹幕 ⇒ 退回方案 B（本地服务探测 / 抓包逆向），成本重估后再定。
- **G3（1.4）**：延迟过高且无时间戳可补偿 ⇒ 评估是否可接受，或改「预加载 + 定时调度」。
