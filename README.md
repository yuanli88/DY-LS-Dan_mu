<div align="center">

# 弹幕叠加 · danmaku-overlay

**补帧只吃干净画面，弹幕自己画在画面上。**

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011-0078D4?logo=windows&logoColor=white)](#环境要求)
[![Node](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](#环境要求)
[![Deps](https://img.shields.io/badge/deps-0-success)](#特点)

</div>

---

## 这是什么

用 [Lossless Scaling](https://store.steampowered.com/app/993090/Lossless_Scaling/)（小黄鸭）给直播补帧时，
画面会越补越糊——它按**整屏变化率**推算运动，而滚动的网页弹幕把变化率顶得很高，真正的视频画面反而被当成噪声。

这个项目把两件事拆开：网页里的弹幕用 CSS 藏起来，DOM 照常更新但不上屏；弹幕另走一条 `WebSocket` 通道读出来，
用一层**全屏透明、鼠标穿透、常驻置顶**的窗口自己渲染在画面之上。

结果就是补帧算法只看到干净的视频，弹幕由我们自己画——清晰度和流畅度不再互相拖累。

## 特点

- 🎯 **弹幕独立渲染** —— 90 帧合成，半屏能挂 80 条左右，不设同屏条数上限
- 🔌 **旁听播放器自己的弹幕流** —— 聊天面板收起、F11 全屏都不影响采集
- 📦 **零第三方依赖** —— 只用 Node 内置模块 + 原生 Win32/GDI+，protobuf 解码手写 72 行
- 🎛️ **网页控制中心** —— 开浏览器、开始抓、开关弹幕窗、切区域/字号/透明度、关键词过滤、重复弹幕冷却，一页搞定
- 🔒 **纯本地** —— 只监听 `127.0.0.1`，弹幕只落本地文件，不向任何服务器发送数据

## 快速开始

```bash
git clone https://github.com/yuanli88/-.git
```

1. 双击根目录的 **`控制中心.bat`**（黑窗口把面板打开后自己会关，不用手动关）
2. 在面板里点 **打开抖音** → 浏览器里挑一个直播间 → **开始抓弹幕** → **打开弹幕窗**
3. 想调区域、字号、透明度，直接在面板里点即可

关闭弹幕层按 **`Ctrl + Alt + D`**（它是鼠标穿透的，点不到）。

不想用了：点控制面板的 **一键全部退出**，或者直接关掉控制面板窗口——弹幕窗、采集、抓弹幕浏览器和后台服务会一起关掉。按 F5 刷新面板不会误关（刷新会自动撤回退出）。万一面板已经关了，双击根目录的 **`一键关闭.bat`** 兜底。

## 环境要求

| 项 | 说明 |
|---|---|
| 系统 | Windows 10 / 11 |
| Node.js | 22+（用到全局 `fetch` 与 `WebSocket`） |
| 浏览器 | Edge 或 Chrome（走调试端口 9222） |
| 补帧 | 可选，任意工具都行，本工具不依赖它 |

不需要 .NET SDK 或 Visual Studio，C# 渲染器由 PowerShell 现场编译。

## 已知限制

- **只支持 Windows**：透明层是 Win32 + GDI+，没有跨平台版本。
- **依赖抖音 protobuf 字段号**：平台改了就得跟着改解码；一条都解不出时用 `node app/server.js --wstest 8` 验证。
- **只读聊天**：送礼、进场、点赞直接丢弃，画面上只有人说的话。
- **浏览器别最小化**：会被系统节流，采集速率掉到约 1/10。
- **不回放历史**：只显示打开弹幕窗之后新抓到的弹幕。

## 把改动推回 GitHub

双击 `推送.bat`。脚本自己找 git：系统装的优先，没有就用 WorkBuddy 自带的那份 PortableGit（本机 `git` 不在 PATH 里）。

两个前提，都是本机环境特有的：

- **Steam++（Watt Toolkit）的加速器要开着**。它把 `github.com` 写进 hosts 指到 `127.0.0.1`，靠本地代理转发；进程没跑时就是在连一个空端口，git 报 `Recv failure: Connection was reset`。可以用 `netstat -ano | findstr :443` 看监听者是不是 `Steam++.Accelerator`。
- **证书吊销检查要关掉**。代理换过证书（本地 CA 已装进信任根），但吊销列表查不到，schannel 会报 `CRYPT_E_NO_REVOCATION_CHECK`。已写进 git 全局配置：`http.sslBackend=schannel` + `http.schannelCheckRevoke=false`。

## 更多文档

- [`danmaku-overlay/docs/CHANGELOG.md`](danmaku-overlay/docs/CHANGELOG.md) —— 设计取舍、踩坑记录、实测数据
- [`danmaku-overlay/README.md`](danmaku-overlay/README.md) —— 开发者文档：架构、配置项、编码约束、排查表、换图标流程

## 声明

个人自用的观看辅助工具：不下载、不录制、不转发直播内容，不改动直播端的任何数据。
采集仅在本地进行。请自行遵守直播平台的服务条款，因使用本工具产生的账号风险由使用者承担。
