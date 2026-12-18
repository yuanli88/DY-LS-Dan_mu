using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class DibOverlay
{
    // ---------------- Win32 ----------------
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    public struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER {
        public uint biSize; public int biWidth, biHeight;
        public ushort biPlanes, biBitCount;
        public uint biCompression, biSizeImage;
        public int biXPelsPerMeter, biYPelsPerMeter;
        public uint biClrUsed, biClrImportant;
    }
    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO { public BITMAPINFOHEADER bmiHeader; public uint bmiColors; }

    [StructLayout(LayoutKind.Sequential)]
    public struct MSG {
        public IntPtr hwnd; public uint message;
        public IntPtr wParam, lParam; public uint time; public POINT pt;
    }

    public delegate IntPtr WndProcDelegate(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct WNDCLASSEX {
        public uint cbSize, style;
        public WndProcDelegate lpfnWndProc;
        public int cbClsExtra, cbWndExtra;
        public IntPtr hInstance, hIcon, hCursor, hbrBackground;
        public string lpszMenuName, lpszClassName;
        public IntPtr hIconSm;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern ushort RegisterClassEx(ref WNDCLASSEX c);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern IntPtr CreateWindowEx(uint exStyle, string cls, string name, uint style,
        int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);

    [DllImport("user32.dll")] static extern IntPtr DefWindowProc(IntPtr h, uint m, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] static extern int GetMessage(out MSG m, IntPtr h, uint min, uint max);
    [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
    [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
    [DllImport("user32.dll")] static extern bool PostQuitMessage(int code);
    [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mod, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr h, IntPtr id, uint ms, IntPtr proc);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int idx);
    [DllImport("user32.dll")] static extern IntPtr GetDC(IntPtr h);
    [DllImport("user32.dll")] static extern int ReleaseDC(IntPtr h, IntPtr dc);

    [DllImport("gdi32.dll")] static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] static extern IntPtr CreateDIBSection(IntPtr dc, ref BITMAPINFO bmi, uint usage, out IntPtr bits, IntPtr sec, uint off);
    [DllImport("gdi32.dll")] static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")] static extern bool DeleteDC(IntPtr dc);

    [DllImport("user32.dll")]
    static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT dstPt, ref SIZE size,
        IntPtr src, ref POINT srcPt, int color, ref BLENDFUNCTION bf, uint flags);

    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint p);
    [DllImport("winmm.dll")] static extern uint timeEndPeriod(uint p);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);

    // 进程内设置 DPI 感知：powershell.exe 默认不感知，缩放屏（125%/150%）上 GetSystemMetrics
    // 拿到的是逻辑分辨率，分层窗口被 DWM 拉伸后文字发虚、尺寸也对不上物理像素
    [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static void EnableDpiAwareness()
    {
        try {
            // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4（Win10 1703+）
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        } catch { }
        try { SetProcessDPIAware(); } catch { }   // 旧系统退回 System Aware
    }

    const uint WS_POPUP = 0x80000000;
    const uint WS_VISIBLE = 0x10000000;
    const uint WS_EX_LAYERED = 0x00080000;
    const uint WS_EX_TRANSPARENT = 0x00000020;
    const uint WS_EX_TOPMOST = 0x00000008;
    const uint WS_EX_TOOLWINDOW = 0x00000080;
    const uint WS_EX_NOACTIVATE = 0x08000000;
    const uint ULW_ALPHA = 2;
    const uint DIB_RGB_COLORS = 0;
    const int WM_HOTKEY = 0x0312;
    const int WM_TIMER = 0x0113;
    const uint SWP_NOSIZE = 0x0001, SWP_NOMOVE = 0x0002, SWP_NOACTIVATE = 0x0010;
    static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);

    // ---------------- 配置 ----------------
    int fontSize, maxItems, margin, winW, winH, laneCount, laneH;
    double speed, opacity;
    string region, feedPath, statsPath, cfgPath;
    bool demo, wantStats;
    int demoInterval;

    // ---------------- 窗口与画布 ----------------
    IntPtr hwnd, memDC, hBitmap, bits;
    byte[] dst;              // 目标位图（预乘 BGRA），每帧清零重画
    int stride;
    static WndProcDelegate keptProc;   // 必须留着引用，不然会被 GC 掉、回调直接崩

    // ---------------- 弹幕 ----------------
    class Item {
        public byte[] Pix; public int W, H, Stride;
        public double X; public int Y, Lane;
    }
    readonly List<Item> items = new List<Item>();
    readonly List<FeedMsg> queue = new List<FeedMsg>();
    readonly object queueLock = new object();
    Item[] laneLast;

    class FeedMsg { public string T; }

    int dropQueue, dropOld;
    long feedPos;
    bool feedPrimed;   // 首次轮询要把位置跳到文件末尾，见 PollFeed
    double lastPollMs, lastAdmitMs, lastStatsMs, lastDemoMs, lastTickMs, lastCfgMs;
    long frames;
    Stopwatch sw;
    volatile bool running = true;

    // ---------------- 字体与文字图块 ----------------
    Font font;
    static readonly int Pad = 8;   // 阴影向外扩散的余量，太小会把光晕切掉

    // =============== 入口 ===============
    public static void Run(int fontSize, double speed, int maxItems, double opacity, int margin,
                           string region, bool demo, int demoInterval, bool wantStats,
                           string feedPath, string statsPath, string cfgPath)
    {
        var o = new DibOverlay();
        o.fontSize = fontSize; o.speed = speed; o.maxItems = maxItems;
        o.opacity = opacity; o.margin = margin; o.region = region;
        o.demo = demo; o.demoInterval = demoInterval; o.wantStats = wantStats;
        o.feedPath = feedPath; o.statsPath = statsPath; o.cfgPath = cfgPath;
        o.RunCore();
    }

    void RunCore()
    {
        EnableDpiAwareness();  // 必须在读屏幕尺寸之前：让 GetSystemMetrics 返回物理像素
        timeBeginPeriod(1);   // 让 Thread.Sleep(1~8) 真的按毫秒走，不然会被抬到 15.6ms

        winW = GetSystemMetrics(0);
        int scrH = GetSystemMetrics(1);
        winH = scrH;
        if (region == "half") winH = (int)(scrH * 0.5);
        else if (region == "quarter") winH = (int)(scrH * 0.25);

        laneH = (int)Math.Ceiling(fontSize * 1.55);
        laneCount = Math.Max(1, (winH - margin) / laneH);
        laneLast = new Item[laneCount];

        font = new Font("Microsoft YaHei", fontSize, FontStyle.Bold, GraphicsUnit.Pixel);

        CreateWindow();
        CreateSurface();

        sw = Stopwatch.StartNew();
        lastPollMs = lastAdmitMs = lastStatsMs = lastDemoMs = lastTickMs = 0;

        var rt = new Thread(RenderLoop);
        rt.IsBackground = true;
        rt.Priority = ThreadPriority.AboveNormal;
        rt.Start();

        if (wantStats) Console.WriteLine(string.Format("win=0,0 {0}x{1}  lanes={2}  renderer=dib", winW, winH, laneCount));

        MessageLoop();

        running = false;
        Cleanup();
        timeEndPeriod(1);
    }

    // =============== 窗口 ===============
    void CreateWindow()
    {
        IntPtr inst = GetModuleHandle(null);
        string cls = "DanmakuDibOverlay";

        keptProc = WndProc;
        var wc = new WNDCLASSEX();
        wc.cbSize = (uint)Marshal.SizeOf(typeof(WNDCLASSEX));
        wc.style = 0;
        wc.lpfnWndProc = keptProc;
        wc.hInstance = inst;
        wc.lpszClassName = cls;
        RegisterClassEx(ref wc);

        uint ex = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        // WS_VISIBLE 不能省：CreateWindowEx 不自动显示窗口，缺了它窗口建得出来、
        // UpdateLayeredWindow 也返回成功，但屏幕上什么都看不到
        hwnd = CreateWindowEx(ex, cls, "danmaku-dib", WS_POPUP | WS_VISIBLE, 0, 0, winW, winH, IntPtr.Zero, IntPtr.Zero, inst, IntPtr.Zero);
        if (hwnd == IntPtr.Zero) throw new Exception("CreateWindowEx 失败，错误码 " + Marshal.GetLastWin32Error());

        SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
        RegisterHotKey(hwnd, 1, 0x0001 | 0x0002, 0x44);   // Ctrl+Alt+D
        SetTimer(hwnd, new IntPtr(2), 2000, IntPtr.Zero); // 定时重钉 TopMost，DWM 有时会把它压下去
    }

    void CreateSurface()
    {
        IntPtr screen = GetDC(IntPtr.Zero);
        memDC = CreateCompatibleDC(screen);
        ReleaseDC(IntPtr.Zero, screen);

        var bmi = new BITMAPINFO();
        bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
        bmi.bmiHeader.biWidth = winW;
        bmi.bmiHeader.biHeight = -winH;      // 负数 = 自上而下，行序跟屏幕一致，省得每帧倒着算
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = 0;     // BI_RGB

        hBitmap = CreateDIBSection(memDC, ref bmi, DIB_RGB_COLORS, out bits, IntPtr.Zero, 0);
        if (hBitmap == IntPtr.Zero) throw new Exception("CreateDIBSection 失败");
        SelectObject(memDC, hBitmap);

        stride = winW * 4;
        dst = new byte[stride * winH];
    }

    IntPtr WndProc(IntPtr h, uint msg, IntPtr wp, IntPtr lp)
    {
        if (msg == WM_HOTKEY) { PostQuitMessage(0); return IntPtr.Zero; }
        if (msg == WM_TIMER) {
            SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE);
            return IntPtr.Zero;
        }
        return DefWindowProc(h, msg, wp, lp);
    }

    void MessageLoop()
    {
        MSG m;
        while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) {
            TranslateMessage(ref m);
            DispatchMessage(ref m);
        }
    }

    void Cleanup()
    {
        try { UnregisterHotKey(hwnd, 1); } catch { }
        try { DestroyWindow(hwnd); } catch { }
        try { if (hBitmap != IntPtr.Zero) DeleteObject(hBitmap); } catch { }
        try { if (memDC != IntPtr.Zero) DeleteDC(memDC); } catch { }
        try { if (font != null) font.Dispose(); } catch { }
    }

    // =============== 渲染循环 ===============
    void RenderLoop()
    {
        while (running) {
            double t0 = sw.Elapsed.TotalMilliseconds;
            try {
                Tick(t0);
                double used = sw.Elapsed.TotalMilliseconds - t0;
                // 目标 90 帧。留 1ms 余量，避免 sleep 上来就被下一帧判定超时
                int wait = (int)Math.Round(1000.0 / 90.0 - used);
                if (wait > 0) Thread.Sleep(wait);
            } catch {
                Thread.Sleep(16);
            }
        }
    }

    void Tick(double nowMs)
    {
        double dt = nowMs - lastTickMs;
        if (dt < 0.5) return;
        lastTickMs = nowMs;

        // 顺序：先补数据、再放行、再移动、最后画。都在同一个线程里，不用加锁
        // Demo 时不碰真实弹幕文件：否则线上攒下的历史会一股脑灌进来，跟 WPF 那版的条件就不一样了
        if (nowMs - lastPollMs >= 120) {
            lastPollMs = nowMs;
            if (demo) MakeDemo(nowMs); else PollFeed();
        }
        if (nowMs - lastAdmitMs >= 70) { lastAdmitMs = nowMs; AdmitAll(); }
        // 透明度是控制中心拖滑块改的，读文件跟着变就行 —— 不用重启窗口，
        // 否则屏上正在飘的弹幕会被清掉，而且弹幕窗会从文件末尾重新接、中间几条就没了
        if (nowMs - lastCfgMs >= 500) { lastCfgMs = nowMs; PollOpacity(); }
        // 统计文件无条件写：控制中心靠它显示"屏上/排队/丢了几条"。
        // 以前挂在 -Stats 上，而控制中心起弹幕窗时不传这个参数，结果面板一直是空的
        if (nowMs - lastStatsMs >= 3000) { lastStatsMs = nowMs; WriteStats(); }

        Move(dt);
        Compose();
        Present();
        frames++;
    }

    void Move(double dt)
    {
        double shift = speed * dt / 1000.0;
        for (int i = items.Count - 1; i >= 0; i--) {
            Item it = items[i];
            it.X -= shift;
            if (it.X + it.W < 0) {
                if (laneLast[it.Lane] == it) laneLast[it.Lane] = null;
                items.RemoveAt(i);
            }
        }
    }

    // 一次最多放 6 条：空轨道多的时候逐条放太慢，队列会堆起来
    void AdmitAll()
    {
        int n = 0;
        while (n < 6) {
            FeedMsg msg = null;
            lock (queueLock) {
                if (queue.Count > 0) { msg = queue[0]; queue.RemoveAt(0); }
            }
            if (msg == null) break;
            if (!AddBubble(msg.T)) {
                lock (queueLock) queue.Insert(0, msg);   // 挤不上去，放回队首等下一轮
                break;
            }
            n++;
        }
    }

    int FreeLane()
    {
        var empty = new List<int>();
        var ready = new List<int>();
        for (int i = 0; i < laneCount; i++) {
            Item last = laneLast[i];
            if (last == null) empty.Add(i);
            else if (last.X + last.W + 48 <= winW) ready.Add(i);
        }
        if (empty.Count > 0) return empty[rand.Next(empty.Count)];
        if (ready.Count > 0) return ready[rand.Next(ready.Count)];
        return -1;
    }
    Random rand = new Random();

    bool AddBubble(string text)
    {
        if (string.IsNullOrEmpty(text)) return true;

        // 先看有没有可用轨道，再光栅化：轨道全满时直接放回队首等下一轮，
        // 别每 70ms 把同一条弹幕重新画一遍（GDI+ 绘制 + 模糊白做）
        int lane = FreeLane();
        if (lane < 0) return false;   // 所有轨道都还占着，留着下一轮再放

        byte[] pix; int w, h, st;
        MakeTile(text, out pix, out w, out h, out st);

        var it = new Item();
        it.Pix = pix; it.W = w; it.H = h; it.Stride = st;
        it.X = winW;
        it.Y = margin + lane * laneH;
        it.Lane = lane;
        items.Add(it);
        laneLast[lane] = it;

        // maxItems <= 0 表示不设上限：能挂多少条完全由轨道让位决定
        if (maxItems > 0) {
            while (items.Count > maxItems) {
                Item old = items[0];
                if (laneLast[old.Lane] == old) laneLast[old.Lane] = null;
                items.RemoveAt(0);
                dropOld++;
            }
        }
        return true;
    }

    // =============== 合成与提交 ===============
    void Compose()
    {
        Array.Clear(dst, 0, dst.Length);
        for (int k = 0; k < items.Count; k++) {
            Item it = items[k];
            int x0 = (int)Math.Round(it.X);
            if (x0 >= winW || x0 + it.W <= 0) continue;

            int y0 = it.Y;
            for (int y = 0; y < it.H; y++) {
                int dy = y0 + y;
                if (dy < 0 || dy >= winH) continue;
                int si = y * it.Stride;
                int di = dy * stride;
                for (int x = 0; x < it.W; x++) {
                    int px = x0 + x;
                    if (px < 0 || px >= winW) continue;
                    int a = it.Pix[si + x * 4 + 3];
                    if (a == 0) continue;
                    // 两边都是预乘过的，over 合成直接相加：dst = src + dst*(1-srcA)
                    int inv = 255 - a;
                    int d = di + px * 4;
                    int s = si + x * 4;
                    dst[d]     = (byte)(it.Pix[s]     + (dst[d]     * inv) / 255);
                    dst[d + 1] = (byte)(it.Pix[s + 1] + (dst[d + 1] * inv) / 255);
                    dst[d + 2] = (byte)(it.Pix[s + 2] + (dst[d + 2] * inv) / 255);
                    dst[d + 3] = (byte)(a             + (dst[d + 3] * inv) / 255);
                }
            }
        }

        Marshal.Copy(dst, 0, bits, dst.Length);
    }

    void Present()
    {
        var ptDst = new POINT();
        var ptSrc = new POINT();
        var size = new SIZE(); size.cx = winW; size.cy = winH;
        var bf = new BLENDFUNCTION();
        bf.BlendOp = 0;                 // AC_SRC_OVER
        bf.BlendFlags = 0;
        bf.SourceConstantAlpha = (byte)Math.Max(0, Math.Min(255, (int)(opacity * 255)));
        bf.AlphaFormat = 1;             // AC_SRC_ALPHA
        UpdateLayeredWindow(hwnd, IntPtr.Zero, ref ptDst, ref size, memDC, ref ptSrc, 0, ref bf, ULW_ALPHA);
    }

    // =============== 文字图块 ===============
    // 一条弹幕只渲染一次：黑字 → 模糊成柔光晕 → 叠白字 → 预乘。
    // 之后每帧只是在 Compose 里搬这张图，不再碰字体和排版。
    void MakeTile(string text, out byte[] pix, out int w, out int h, out int st)
    {
        string shown = text;
        SizeF sz;
        using (var probe = new Bitmap(1, 1))
        using (var pg = Graphics.FromImage(probe))
        using (var sf = StringFormat.GenericTypographic) {
            sf.FormatFlags |= StringFormatFlags.NoWrap | StringFormatFlags.MeasureTrailingSpaces;
            sz = pg.MeasureString(text, font, new PointF(0, 0), sf);

            // 太长的截断加省略号：GDI+ 不会自动 Ellipsis，得自己减字
            double maxW = Math.Min(winW - 2 * margin, winW * 0.62) - Pad * 2;
            if (sz.Width > maxW) {
                for (int n = text.Length - 1; n > 0; n--) {
                    string cut = text.Substring(0, n) + "…";
                    SizeF s2 = pg.MeasureString(cut, font, new PointF(0, 0), sf);
                    if (s2.Width <= maxW) { shown = cut; sz = s2; break; }
                    if (n == 1) { shown = "…"; sz = pg.MeasureString(shown, font, new PointF(0, 0), sf); break; }
                }
            }
        }

        w = (int)Math.Ceiling(sz.Width) + Pad * 2;
        h = Math.Max((int)Math.Ceiling(sz.Height), (int)Math.Ceiling(font.GetHeight())) + Pad * 2;
        st = w * 4;

        using (var bmp = new Bitmap(w, h, PixelFormat.Format32bppArgb))
        using (var g = Graphics.FromImage(bmp)) {
            g.TextRenderingHint = TextRenderingHint.AntiAlias;   // 透明底不能用 ClearType，会出彩边
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(Color.Transparent);

            using (var sf = StringFormat.GenericTypographic)
            using (var black = new SolidBrush(Color.Black))
            using (var white = new SolidBrush(Color.White)) {
                sf.FormatFlags |= StringFormatFlags.NoWrap;

                // 阴影先画，再做模糊，最后才是白字 —— 顺序反了白字会被一起糊掉
                g.DrawString(shown, font, black, new PointF(Pad, Pad), sf);

                var rect = new Rectangle(0, 0, w, h);
                BitmapData bd = bmp.LockBits(rect, ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
                try {
                    int n = bd.Stride * h;
                    byte[] buf = new byte[n];
                    Marshal.Copy(bd.Scan0, buf, 0, n);
                    Blur(buf, bd.Stride, w, h, 3, 2);
                    Marshal.Copy(buf, 0, bd.Scan0, n);
                } finally { bmp.UnlockBits(bd); }

                g.DrawString(shown, font, white, new PointF(Pad, Pad), sf);
            }

            // 直通 alpha → 预乘：Compose 里直接相加，省掉每帧乘法
            var rect2 = new Rectangle(0, 0, w, h);
            BitmapData bd2 = bmp.LockBits(rect2, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try {
                pix = new byte[bd2.Stride * h];
                Marshal.Copy(bd2.Scan0, pix, 0, pix.Length);
                for (int i = 0; i < pix.Length; i += 4) {
                    int a = pix[i + 3];
                    if (a == 0) { pix[i] = pix[i + 1] = pix[i + 2] = 0; continue; }
                    if (a == 255) continue;
                    pix[i]     = (byte)(pix[i]     * a / 255);
                    pix[i + 1] = (byte)(pix[i + 1] * a / 255);
                    pix[i + 2] = (byte)(pix[i + 2] * a / 255);
                }
                if (bd2.Stride != w * 4) {
                    // LockBits 给的 stride 可能带对齐填充，这里摊平成紧凑的 w*4
                    byte[] packed = new byte[w * 4 * h];
                    for (int y = 0; y < h; y++)
                        Buffer.BlockCopy(pix, y * bd2.Stride, packed, y * w * 4, w * 4);
                    pix = packed; st = w * 4;
                }
            } finally { bmp.UnlockBits(bd2); }
        }
    }

    // 分离式 box blur，两遍近似高斯。只用来糊阴影，颜色是纯黑，糊出来就是柔和的黑晕
    static void Blur(byte[] buf, int stride, int w, int h, int r, int passes)
    {
        byte[] tmp = new byte[buf.Length];
        int span = r * 2 + 1;
        for (int p = 0; p < passes; p++) {
            // 横向
            for (int y = 0; y < h; y++) {
                int row = y * stride;
                for (int x = 0; x < w; x++) {
                    int sb = 0, sg = 0, sr2 = 0, sa = 0, cnt = 0;
                    for (int k = -r; k <= r; k++) {
                        int xx = x + k;
                        if (xx < 0 || xx >= w) continue;
                        int o = row + xx * 4;
                        sb += buf[o]; sg += buf[o + 1]; sr2 += buf[o + 2]; sa += buf[o + 3];
                        cnt++;
                    }
                    int d = row + x * 4;
                    tmp[d] = (byte)(sb / cnt); tmp[d + 1] = (byte)(sg / cnt);
                    tmp[d + 2] = (byte)(sr2 / cnt); tmp[d + 3] = (byte)(sa / cnt);
                }
            }
            // 纵向
            for (int x = 0; x < w; x++) {
                for (int y = 0; y < h; y++) {
                    int sb = 0, sg = 0, sr2 = 0, sa = 0, cnt = 0;
                    for (int k = -r; k <= r; k++) {
                        int yy = y + k;
                        if (yy < 0 || yy >= h) continue;
                        int o = yy * stride + x * 4;
                        sb += tmp[o]; sg += tmp[o + 1]; sr2 += tmp[o + 2]; sa += tmp[o + 3];
                        cnt++;
                    }
                    int d = y * stride + x * 4;
                    buf[d] = (byte)(sb / cnt); buf[d + 1] = (byte)(sg / cnt);
                    buf[d + 2] = (byte)(sr2 / cnt); buf[d + 3] = (byte)(sa / cnt);
                }
            }
        }
    }

    // =============== 数据源 ===============
    void PollFeed()
    {
        try {
            if (!File.Exists(feedPath)) return;
            long len = new FileInfo(feedPath).Length;

            // 第一次轮询先跳到文件末尾：jsonl 里躺着的是往次抓的整段历史，
            // 从 0 开始读会一股脑灌进队列（60 上限），既全被挤掉，屏幕上还全是几分钟前的话。
            // 弹幕窗只负责"点了打开之后"新写进来的行。
            if (!feedPrimed) { feedPrimed = true; feedPos = len; return; }

            // 文件被换掉/清空：也从新末尾接着走，不回放
            if (len < feedPos) { feedPos = len; return; }
            if (len == feedPos) return;

            string txt;
            using (var fs = new FileStream(feedPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite)) {
                fs.Seek(feedPos, SeekOrigin.Begin);
                int n = (int)(len - feedPos);
                byte[] buf = new byte[n];
                int read = fs.Read(buf, 0, n);
                txt = Encoding.UTF8.GetString(buf, 0, read);
            }

            // 只吃完整的行，半行留着下轮再读，避免 JSON 被截断
            int lastNl = txt.LastIndexOf('\n');
            if (lastNl < 0) return;
            string ok = txt.Substring(0, lastNl);
            feedPos += Encoding.UTF8.GetByteCount(ok) + 1;

            foreach (string line in ok.Split('\n')) {
                string s = line.Trim();
                if (s.Length == 0) continue;
                string t = JsonField(s, "t");
                if (!string.IsNullOrEmpty(t)) {
                    lock (queueLock) {
                        queue.Add(new FeedMsg { T = t });
                        while (queue.Count > 60) { queue.RemoveAt(0); dropQueue++; }
                    }
                }
            }
        } catch {
            // 读失败就保持位置不动，下一轮重试。
            // 以前这里把 feedPos 归零，一次抖动就会把整段历史重放一遍
        }
    }

    // 只取一个字符串字段，不引 JSON 库。
    // 键和冒号之间允许空白：server.js 写的是紧凑格式，但别的写法（带空格）也得能读，
    // 不然一条都取不出来、屏幕上却是空的，很难查
    static string JsonField(string json, string key)
    {
        string pat = "\"" + key + "\"";
        int i = json.IndexOf(pat, StringComparison.Ordinal);
        if (i < 0) return null;
        i += pat.Length;
        while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
        if (i >= json.Length || json[i] != ':') return null;
        i++;
        while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
        if (i >= json.Length || json[i] != '"') return null;
        i++;
        var sb = new StringBuilder();
        while (i < json.Length) {
            char c = json[i];
            if (c == '"') return sb.ToString();
            if (c == '\\' && i + 1 < json.Length) {
                i++;
                char e = json[i];
                if (e == 'n') sb.Append('\n');
                else if (e == 'r') sb.Append('\r');
                else if (e == 't') sb.Append('\t');
                else if (e == 'u' && i + 4 < json.Length) {
                    string hex = json.Substring(i + 1, 4);
                    int code;
                    if (int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out code)) sb.Append((char)code);
                    i += 4;
                } else sb.Append(e);
                i++;
                continue;
            }
            sb.Append(c);
            i++;
        }
        return null;
    }

    // 从 overlay-config.json 读透明度。这是唯一一个不用重启就能改的显示参数：
    // 控制中心写文件，这里每 500ms 读一次，Present() 里 SourceConstantAlpha 立刻跟上
    void PollOpacity()
    {
        if (string.IsNullOrEmpty(cfgPath)) return;
        try {
            if (!File.Exists(cfgPath)) return;
            double? v = JsonNumber(File.ReadAllText(cfgPath, Encoding.UTF8), "opacity");
            if (v == null) return;
            opacity = Math.Max(0.2, Math.Min(1.0, v.Value));   // 下限跟 config.js 的 OPACITY_MIN 一致
        } catch {
            // 正被控制端写入时可能读到半个文件，保持当前值，下次轮询再试
        }
    }

    // 取一个数字字段。规则同 JsonField：只认 数字 / 小数点 / 正负号 / 指数，
    // 读到别的字符就停 —— 配置文件是我们自己写的，不需要通用 JSON 解析
    static double? JsonNumber(string json, string key)
    {
        string pat = "\"" + key + "\"";
        int i = json.IndexOf(pat, StringComparison.Ordinal);
        if (i < 0) return null;
        i += pat.Length;
        while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
        if (i >= json.Length || json[i] != ':') return null;
        i++;
        while (i < json.Length && (json[i] == ' ' || json[i] == '\t')) i++;
        int start = i;
        while (i < json.Length) {
            char c = json[i];
            if ((c >= '0' && c <= '9') || c == '.' || c == '-' || c == '+' || c == 'e' || c == 'E') { i++; continue; }
            break;
        }
        if (i == start) return null;
        double d;
        if (!double.TryParse(json.Substring(start, i - start), System.Globalization.NumberStyles.Float,
                             System.Globalization.CultureInfo.InvariantCulture, out d)) return null;
        if (double.IsNaN(d) || double.IsInfinity(d)) return null;
        return d;
    }

    void MakeDemo(double nowMs)
    {
        if (nowMs - lastDemoMs < demoInterval) return;
        lastDemoMs = nowMs;
        string[] names = { "小林", "阿杰", "橙子", "夜行", "K", "小明", "老王", "糖糖" };
        string[] words = { "这波操作可以", "主播今天状态不错", "钻石点点点", "这个地图我熟", "下班了明天见", "666", "刚来，讲到哪了", "这个赛季刀皮十连发" };
        lock (queueLock) {
            queue.Add(new FeedMsg { T = words[rand.Next(words.Length)] });
            while (queue.Count > 60) { queue.RemoveAt(0); dropQueue++; }
        }
    }

    void WriteStats()
    {
        try {
            var lanes = new HashSet<int>();
            for (int i = 0; i < items.Count; i++) lanes.Add(items[i].Lane);
            int queued;
            lock (queueLock) queued = queue.Count;
            string opStr = opacity.ToString("0.00", System.Globalization.CultureInfo.InvariantCulture);
            string json = string.Format(
                "{{\"onscreen\":{0},\"queued\":{1},\"lanes\":{2},\"lanesUsed\":{3},\"dropQueue\":{4},\"dropOld\":{5},\"fps\":{6:N1},\"region\":\"{7}\",\"renderer\":\"dib\",\"opacity\":{9},\"at\":{8}}}",
                items.Count, queued, laneCount, lanes.Count, dropQueue, dropOld,
                frames / 3.0, region, DateTimeOffset.Now.ToUnixTimeSeconds(), opStr);
            File.WriteAllText(statsPath, json, new UTF8Encoding(false));
            double fps = frames / 3.0;
            frames = 0;   // 不管打不打屏，都得清零，否则这个数会一路累加到没意义
            if (wantStats) {
                Console.WriteLine(string.Format("fps={0:N1}  onscreen={1}  lanes={2}/{3}  queued={4}", fps, items.Count, lanes.Count, laneCount, queued));
            }
        } catch { }
    }
}