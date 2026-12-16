using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text.Json;
using System.Security.Cryptography;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Windows.Interop;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shell;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;

namespace GeoWorkspaceStudio;

public partial class MainWindow : Window
{
    private Process? _python;
    private WindowsChildJob? _pythonJob;
    private bool _closing;
    private bool _starting;
    private bool _desktopClosePending;
    private bool _desktopCloseAcked;
    private bool _desktopCloseApproved;
    private bool _exitInProgress;
    private bool _exitCompleted;
    private string _desktopCloseNonce = "";
    private HwndSource? _hwndSource;
    private bool _workspaceAuthenticated;
    private bool _loginRegionActive;
    private bool _isDarkTheme;
    private int _workspaceTransitionVersion;
    private int _loadingCoverVersion;
    private bool _initialLoginRevealed;
    // The main workspace is square/fullscreen; only the login Form is rounded.
    private const int DwmWindowCornerPreference = 33;
    private int _stopped;
    private int _port;
    private string _diagnosticKey = "";
    private readonly HttpClient _client = new() { Timeout = TimeSpan.FromSeconds(2) };

    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern IntPtr CreateRoundRectRgn(int left, int top, int right, int bottom,
        int ellipseWidth, int ellipseHeight);
    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern bool DeleteObject(IntPtr handle);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern int SetWindowRgn(IntPtr hwnd, IntPtr region, bool redraw);

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();
    [DllImport("user32.dll", CharSet = CharSet.Auto)]
    private static extern IntPtr SendMessage(IntPtr hwnd, int message, IntPtr wParam, IntPtr lParam);
    private const int WmNcLeftButtonDown = 0xA1;
    private const int HtCaption = 0x2;
    private const int WmGetMinMaxInfo = 0x0024;
    // Win32 MINMAXINFO is expressed in native monitor pixels.
    [StructLayout(LayoutKind.Sequential)]
    private struct NativePoint { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeMinMaxInfo
    {
        public NativePoint Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
    }
    // Native physical pixels, unlike WPF ActualWidth (device-independent pixels).
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left, Top, Right, Bottom;
        public int Width => Right - Left;
        public int Height => Bottom - Top;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeMonitorInfo
    {
        public int Size;
        public NativeRect Monitor;
        public NativeRect Work;
        public int Flags;
    }
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetWindowRect(IntPtr hwnd, out NativeRect rectangle);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
    private static extern bool GetMonitorInfo(IntPtr monitor, ref NativeMonitorInfo info);

    [DllImport("dwmapi.dll", PreserveSig = true)]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    // Borderless WPF WindowChrome must honor the actual MONITORINFO.rcWork,
    // otherwise Windows can put the bottom GIS status bar beneath the taskbar.
    private IntPtr HandleNativeWindowMessage(IntPtr hwnd, int message, IntPtr wParam,
        IntPtr lParam, ref bool handled)
    {
        if (message != WmGetMinMaxInfo || lParam == IntPtr.Zero)
            return IntPtr.Zero;

        IntPtr monitor = MonitorFromWindow(hwnd, 2); // nearest monitor
        if (monitor == IntPtr.Zero) return IntPtr.Zero;
        var info = new NativeMonitorInfo { Size = Marshal.SizeOf<NativeMonitorInfo>() };
        if (!GetMonitorInfo(monitor, ref info) ||
            info.Work.Width <= 0 || info.Work.Height <= 0)
            return IntPtr.Zero;

        var limits = Marshal.PtrToStructure<NativeMinMaxInfo>(lParam);
        limits.MaxPosition.X = info.Work.Left - info.Monitor.Left;
        limits.MaxPosition.Y = info.Work.Top - info.Monitor.Top;
        limits.MaxSize.X = info.Work.Width;
        limits.MaxSize.Y = info.Work.Height;
        Marshal.StructureToPtr(limits, lParam, false);
        handled = true;
        return IntPtr.Zero;
    }

    private void ApplyTitlebarTheme(bool isDark)
    {
        _isDarkTheme = isDark;
        try
        {
            IntPtr hwnd = new WindowInteropHelper(this).Handle;
            int dark = isDark ? 1 : 0;
            DwmSetWindowAttribute(hwnd, 20, ref dark, sizeof(int));
            int caption = isDark ? 0x28190E : 0xFAF6F3; // COLORREF BGR
            DwmSetWindowAttribute(hwnd, 35, ref caption, sizeof(int));
            int text = isDark ? 0xFFFFFF : 0x4B321D;
            DwmSetWindowAttribute(hwnd, 36, ref text, sizeof(int));
        }
        catch { /* Older Windows versions may not support these attributes. */ }

        var bg = isDark ? Color.FromRgb(13, 26, 43) : Color.FromRgb(244, 248, 251);
        var panelBg = isDark ? Color.FromRgb(13, 26, 43) : Color.FromRgb(255, 255, 255);
        var cardBg = isDark ? Color.FromRgb(18, 35, 56) : Color.FromRgb(246, 250, 252);
        var cardBorder = isDark ? Color.FromRgb(38, 63, 92) : Color.FromRgb(216, 230, 240);
        var dividerBg = isDark ? Color.FromRgb(31, 52, 77) : Color.FromRgb(228, 239, 246);
        var badgeBg = isDark ? Color.FromRgb(21, 50, 68) : Color.FromRgb(237, 247, 248);
        var badgeBorder = isDark ? Color.FromRgb(47, 94, 117) : Color.FromRgb(195, 219, 225);
        var badgeFg = isDark ? Color.FromRgb(125, 211, 252) : Color.FromRgb(19, 84, 119);
        var fg = isDark ? Color.FromRgb(242, 248, 255) : Color.FromRgb(15, 35, 54);
        var muted = isDark ? Color.FromRgb(148, 174, 197) : Color.FromRgb(92, 118, 138);
        var footerFg = isDark ? Color.FromRgb(116, 146, 172) : Color.FromRgb(126, 151, 170);
        var trackBg = isDark ? Color.FromRgb(25, 48, 72) : Color.FromRgb(220, 232, 241);
        var accent = isDark ? Color.FromRgb(94, 234, 212) : Color.FromRgb(21, 151, 133);

        var bgBrush = new SolidColorBrush(bg);
        Background = bgBrush;
        if (Browser != null)
        {
            Browser.DefaultBackgroundColor = isDark
                ? System.Drawing.Color.FromArgb(255, 13, 26, 43)
                : System.Drawing.Color.FromArgb(255, 244, 248, 251);
        }
        if (LoadingCover != null) LoadingCover.Background = bgBrush;
        if (LoadingRightPanel != null) LoadingRightPanel.Background = new SolidColorBrush(panelBg);
        if (LoadingStepsCard != null)
        {
            LoadingStepsCard.Background = new SolidColorBrush(cardBg);
            LoadingStepsCard.BorderBrush = new SolidColorBrush(cardBorder);
        }
        if (StepDivider1 != null) StepDivider1.Background = new SolidColorBrush(dividerBg);
        if (StepDivider2 != null) StepDivider2.Background = new SolidColorBrush(dividerBg);
        if (LoadingBadgeBorder != null)
        {
            LoadingBadgeBorder.Background = new SolidColorBrush(badgeBg);
            LoadingBadgeBorder.BorderBrush = new SolidColorBrush(badgeBorder);
        }
        if (LoadingBadgeDot != null) LoadingBadgeDot.Fill = new SolidColorBrush(accent);
        if (LoadingBadgeText != null) LoadingBadgeText.Foreground = new SolidColorBrush(badgeFg);
        if (LoadingBrandTitle != null) LoadingBrandTitle.Foreground = new SolidColorBrush(fg);
        if (LoadingBrandSubtitle != null) LoadingBrandSubtitle.Foreground = new SolidColorBrush(muted);
        if (LoadingStatusText != null) LoadingStatusText.Foreground = new SolidColorBrush(muted);
        if (LoadingFooterLeft != null) LoadingFooterLeft.Foreground = new SolidColorBrush(footerFg);
        if (LoadingFooterRight != null) LoadingFooterRight.Foreground = new SolidColorBrush(footerFg);
        if (LoadingProgressBar != null)
        {
            LoadingProgressBar.Foreground = new SolidColorBrush(accent);
            LoadingProgressBar.Background = new SolidColorBrush(trackBg);
        }
    }

    private void UpdateWindowCornerRegion()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero) return;
        bool login = !_workspaceAuthenticated && WindowState != WindowState.Maximized;
        bool dwmRounded = false;
        try
        {
            int preference = login ? 2 : 1; // DWMWCP_ROUND / DWMWCP_DONOTROUND
            dwmRounded = DwmSetWindowAttribute(hwnd, DwmWindowCornerPreference, ref preference, sizeof(int)) == 0;
        }
        catch { /* Older Windows may not support DWM corner preferences. */ }
        if (!login || dwmRounded)
        {
            if (_loginRegionActive)
            {
                SetWindowRgn(hwnd, IntPtr.Zero, true);
                _loginRegionActive = false;
            }
            return;
        }
        var dpi = VisualTreeHelper.GetDpi(this);
        int w = (int)Math.Ceiling(Width * dpi.DpiScaleX);
        int h = (int)Math.Ceiling(Height * dpi.DpiScaleY);
        if (w <= 0 || h <= 0) return;
        int diameter = Math.Max(18, (int)Math.Round(26 * dpi.DpiScaleX));
        IntPtr region = CreateRoundRectRgn(0, 0, w + 1, h + 1, diameter, diameter);
        if (region == IntPtr.Zero) return;
        if (SetWindowRgn(hwnd, region, true) == 0)
        {
            DeleteObject(region); // on success ownership passes to USER32
            return;
        }
        _loginRegionActive = true;
    }

    public MainWindow()
    {
        InitializeComponent();
        Browser.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 244, 248, 251);
        WindowChrome.SetWindowChrome(this, new WindowChrome
        {
            CaptionHeight = 0,
            CornerRadius = new CornerRadius(0),
            GlassFrameThickness = new Thickness(0),
            ResizeBorderThickness = new Thickness(6),
            UseAeroCaptionButtons = false
        });
        StateChanged += (_, _) => { SyncWebChromeState(); UpdateWindowCornerRegion(); };
        SizeChanged += (_, _) => { if (!_workspaceAuthenticated) UpdateWindowCornerRegion(); };
        SourceInitialized += (_, _) =>
        {
            if (PresentationSource.FromVisual(this) is HwndSource source)
            {
                _hwndSource = source;
                source.AddHook(HandleNativeWindowMessage);
            }
            ApplyTitlebarTheme(false);
            UpdateWindowCornerRegion();
        };
        Loaded += async (_, _) =>
        {
            Activate();
            await StartAsync();
        };
        Closing += OnClosingWithProjectGuard;
    }

    public void ShutdownFromSessionEnding()
    {
        _closing = true;
        _desktopCloseApproved = true;
        _exitCompleted = true;
        StopProcess();
    }

    private async void OnClosingWithProjectGuard(object? sender,
        System.ComponentModel.CancelEventArgs e)
    {
        if (_exitCompleted)
        {
            return;
        }
        if (_exitInProgress)
        {
            e.Cancel = true;
            return;
        }
        if (_closing || _desktopCloseApproved ||
            !_workspaceAuthenticated || Browser?.CoreWebView2 == null)
        {
            e.Cancel = true;
            _ = BeginGracefulExitAsync("desktop_window_close");
            return;
        }
        e.Cancel = true;
        if (_desktopClosePending) return;
        _desktopClosePending = true;
        _desktopCloseAcked = false;
        _desktopCloseNonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        var activeNonce = _desktopCloseNonce;
        var nonce = JsonSerializer.Serialize(activeNonce);
        var js = "(async()=>{" +
            "try{window.chrome?.webview?.postMessage({type:'zg-project-close-ack',nonce:" + nonce + "});}catch(_){}" +
            "let approved=false;" +
            "try{approved=(await window.GWProject?.requestHostClose?.())===true;}catch(e){}" +
            "window.chrome?.webview?.postMessage({type:'zg-project-close-response'," +
            "nonce:" + nonce + ",approved:approved});})();";
        // Watchdog: if WebView2 renderer is frozen and never sends close-ack within 2.5s, allow closing cleanly.
        _ = Task.Run(async () =>
        {
            await Task.Delay(2500);
            if (_closing) return;
            await Dispatcher.InvokeAsync(() =>
            {
                if (!_closing && _desktopClosePending && !_desktopCloseAcked &&
                    String.Equals(_desktopCloseNonce, activeNonce, StringComparison.Ordinal))
                {
                    _desktopClosePending = false;
                    _desktopCloseNonce = "";
                    _desktopCloseApproved = true;
                    DesktopDiagnostics.Report("WARNING", "PROJECT_CLOSE_GUARD_TIMEOUT",
                        "关闭守卫等待前端响应超时，执行兜底关闭");
                    _ = BeginGracefulExitAsync("desktop_close_guard_timeout");
                }
            });
        });
        try
        {
            await Browser.CoreWebView2.ExecuteScriptAsync(js);
        }
        catch (Exception ex)
        {
            _desktopClosePending = false;
            _desktopCloseNonce = "";
            _desktopCloseApproved = true;
            DesktopDiagnostics.Report("ERROR", "PROJECT_CLOSE_GUARD", ex.Message);
            _ = BeginGracefulExitAsync("desktop_close_guard_error");
        }
    }

    private void LoadingCover_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.OriginalSource is DependencyObject dep && FindParentButton(dep) != null)
            return;
        if (e.ClickCount == 1 && WindowState != WindowState.Maximized)
        {
            try { DragMove(); } catch (InvalidOperationException) { }
        }
    }

    private static Button? FindParentButton(DependencyObject? current)
    {
        while (current != null)
        {
            if (current is Button b) return b;
            current = VisualTreeHelper.GetParent(current);
        }
        return null;
    }

    private void LoadingCloseButton_Click(object sender, RoutedEventArgs e)
    {
        Close();
    }

    private void UpdateStartupStep(int step, string stateText, bool done, bool active)
    {
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => UpdateStartupStep(step, stateText, done, active));
            return;
        }
        var (dot, label, state) = step switch
        {
            1 => (Step1Dot, Step1Label, Step1State),
            2 => (Step2Dot, Step2Label, Step2State),
            3 => (Step3Dot, Step3Label, Step3State),
            _ => (null, null, null)
        };
        if (dot == null || label == null || state == null) return;
        var doneColor = _isDarkTheme ? Color.FromRgb(52, 211, 153) : Color.FromRgb(16, 154, 114);
        var activeColor = _isDarkTheme ? Color.FromRgb(94, 234, 212) : Color.FromRgb(21, 151, 133);
        var pendingDot = _isDarkTheme ? Color.FromRgb(64, 92, 120) : Color.FromRgb(182, 202, 217);
        var activeLabel = _isDarkTheme ? Color.FromRgb(236, 246, 255) : Color.FromRgb(26, 53, 77);
        var mutedLabel = _isDarkTheme ? Color.FromRgb(148, 174, 197) : Color.FromRgb(92, 118, 138);
        var pendingState = _isDarkTheme ? Color.FromRgb(116, 146, 172) : Color.FromRgb(122, 148, 168);

        dot.Fill = new SolidColorBrush(done ? doneColor : (active ? activeColor : pendingDot));
        label.Foreground = new SolidColorBrush((done || active) ? activeLabel : mutedLabel);
        label.FontWeight = (done || active) ? FontWeights.SemiBold : FontWeights.Normal;
        state.Text = stateText;
        state.Foreground = new SolidColorBrush(done ? doneColor : (active ? activeColor : pendingState));
        state.FontWeight = (done || active) ? FontWeights.SemiBold : FontWeights.Normal;
    }

    private void SetLoadingStatus(string text)
    {
        if (LoadingStatusText == null) return;
        if (!Dispatcher.CheckAccess())
        {
            Dispatcher.BeginInvoke(() => LoadingStatusText.Text = text);
            return;
        }
        LoadingStatusText.Text = text;
    }

    private void RevealBrowserFromLoadingCover()
    {
        if (_closing) return;
        _initialLoginRevealed = true;
        _loadingCoverVersion++;
        Browser.Visibility = Visibility.Visible;
        LoadingCover.Visibility = Visibility.Collapsed;
    }

    private void ArmInitialLoginRevealFallback()
    {
        if (_closing || _initialLoginRevealed) return;
        int coverToken = ++_loadingCoverVersion;
        _ = Task.Run(async () =>
        {
            await Task.Delay(500);
            if (_closing) return;
            await Dispatcher.InvokeAsync(() =>
            {
                if (!_closing && !_initialLoginRevealed && coverToken == _loadingCoverVersion)
                {
                    UpdateStartupStep(3, "已就绪", done: true, active: false);
                    EnterLoginWindowMode();
                }
            });
        });
    }

    private void ShowTransitionCover(string statusText)
    {
        int coverToken = ++_loadingCoverVersion;
        ApplyTitlebarTheme(_isDarkTheme);
        if (LoadingBrandTitle != null) LoadingBrandTitle.Text = "正在进入空间工作站";
        if (LoadingStatusText != null) LoadingStatusText.Text = statusText;
        LoadingCover.Visibility = Visibility.Visible;
        // Safety fallback: ensure LoadingCover never remains stuck if WebView misses painted ACK.
        _ = Task.Run(async () =>
        {
            await Task.Delay(900);
            if (_closing) return;
            await Dispatcher.InvokeAsync(() =>
            {
                if (!_closing && coverToken == _loadingCoverVersion)
                    RevealBrowserFromLoadingCover();
            });
        });
    }

    private void EnterLoginWindowMode()
    {
        if (_closing || _workspaceAuthenticated) return;
        MinWidth = 860;
        MinHeight = 560;
        Width = 990;
        Height = 640;
        Left = SystemParameters.WorkArea.Left +
               Math.Max(0, (SystemParameters.WorkArea.Width - Width) / 2);
        Top = SystemParameters.WorkArea.Top +
              Math.Max(0, (SystemParameters.WorkArea.Height - Height) / 2);
        ShowInTaskbar = true;
        RevealBrowserFromLoadingCover();
        UpdateWindowCornerRegion();
        Activate();
    }

    // Before auth: compact frameless login with unified Web controls.
    // After auth: frameless *maximized* GIS workstation with three Web controls.
    private void ApplyWorkspaceMode(bool authenticated)
    {
        if (_closing) return;
        _workspaceAuthenticated = authenticated;
        MinWidth = 860;
        MinHeight = 560;
        ShowInTaskbar = true;
        int transition = ++_workspaceTransitionVersion;
        if (authenticated)
        {
            // Cover the compact 990x640 WebView surface BEFORE Win32 maximize
            // so the top-left corner never flashes stale login/entrance frames.
            ShowTransitionCover("正在展开空间工作站…");
            UpdateWindowCornerRegion();
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.CanResize;
            WindowState = WindowState.Maximized;
            _ = ConfirmWorkspaceMaximizedAsync(transition);
        }
        else
        {
            if (_initialLoginRevealed)
                RevealBrowserFromLoadingCover();
            WindowState = WindowState.Normal;
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            Width = 990;
            Height = 640;
            Left = SystemParameters.WorkArea.Left +
                   Math.Max(0, (SystemParameters.WorkArea.Width - Width) / 2);
            Top = SystemParameters.WorkArea.Top +
                  Math.Max(0, (SystemParameters.WorkArea.Height - Height) / 2);
        }
        UpdateWindowCornerRegion();
        SyncWebChromeState();
    }

    private bool NativeWindowCoversMonitor()
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero || !GetWindowRect(hwnd, out var rectangle))
            return false;
        var monitor = MonitorFromWindow(hwnd, 2); // MONITOR_DEFAULTTONEAREST
        if (monitor == IntPtr.Zero) return false;
        var info = new NativeMonitorInfo { Size = Marshal.SizeOf<NativeMonitorInfo>() };
        if (!GetMonitorInfo(monitor, ref info)) return false;
        const int tolerance = 8;
        return Math.Abs(rectangle.Left - info.Work.Left) <= tolerance &&
               Math.Abs(rectangle.Top - info.Work.Top) <= tolerance &&
               Math.Abs(rectangle.Right - info.Work.Right) <= tolerance &&
               Math.Abs(rectangle.Bottom - info.Work.Bottom) <= tolerance;
    }

    private async Task ConfirmWorkspaceMaximizedAsync(int transition)
    {
        for (int attempt = 0; attempt < 75; attempt++)
        {
            if (_closing || !_workspaceAuthenticated ||
                transition != _workspaceTransitionVersion) return;
            await Dispatcher.InvokeAsync(() => { },
                System.Windows.Threading.DispatcherPriority.Render);
            if (WindowState == WindowState.Maximized &&
                !_loginRegionActive && NativeWindowCoversMonitor())
            {
                await Dispatcher.InvokeAsync(() => { },
                    System.Windows.Threading.DispatcherPriority.ApplicationIdle);
                if (_closing || !_workspaceAuthenticated ||
                    transition != _workspaceTransitionVersion ||
                    WindowState != WindowState.Maximized) return;
                Browser.CoreWebView2?.PostWebMessageAsJson(
                    "{\"type\":\"zg-workspace-ready\"}");
                DesktopDiagnostics.Report("INFO", "WORKSPACE_MAXIMIZED",
                    $"窗口已最大化：{ActualWidth:0}x{ActualHeight:0}");
                return;
            }
            await Task.Delay(30);
        }
        DesktopDiagnostics.Report("ERROR", "WORKSPACE_MAXIMIZE_TIMEOUT",
            $"窗口扩展未完成：{ActualWidth:0}x{ActualHeight:0}，状态={WindowState}");
        RevealBrowserFromLoadingCover();
        Browser.CoreWebView2?.PostWebMessageAsJson(
            "{\"type\":\"zg-workspace-error\"}");
    }

    private void SyncWebChromeState()
    {
        try
        {
            if (_closing || !_workspaceAuthenticated || Browser?.CoreWebView2 == null)
                return;
            var maximized = WindowState == WindowState.Maximized ? "true" : "false";
            _ = Browser.CoreWebView2.ExecuteScriptAsync(
                "window.ZGWindowChrome?.setMaximized(" + maximized + ");");
        }
        catch (InvalidOperationException) { }
    }

    private void OnWebWindowAction(string? action)
    {
        if (_closing) return;
        switch (action)
        {
            case "minimize":
                WindowState = WindowState.Minimized;
                break;
            case "toggle-maximize":
                if (_workspaceAuthenticated)
                {
                    WindowState = WindowState == WindowState.Maximized
                        ? WindowState.Normal : WindowState.Maximized;
                }
                break;
            case "close":
                Close();
                break;
            case "drag":
                ReleaseCapture();
                SendMessage(new WindowInteropHelper(this).Handle,
                    WmNcLeftButtonDown, new IntPtr(HtCaption), IntPtr.Zero);
                break;
        }
    }

    private static string ProjectRoot
    {
        get
        {
            var d = new DirectoryInfo(AppContext.BaseDirectory);
            for (int i = 0; d != null && i < 8; ++i, d = d.Parent)
            {
                if (File.Exists(Path.Combine(d.FullName, "server", "main.py")))
                    return d.FullName;
            }
            throw new DirectoryNotFoundException(
                "找不到 WebGIS 项目服务目录，请从项目目录运行，或随程序一起部署 server 和 web。");
        }
    }

    private static int FreePort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private async Task InitializeBrowserAsync(string profile)
    {
        var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
        if (!_closing) await Browser.EnsureCoreWebView2Async(environment);
    }

    private async Task InitializeBrowserSafelyAsync(string profile)
    {
        try
        {
            await InitializeBrowserAsync(profile);
        }
        catch (COMException ex) when (!_closing && ex.HResult == unchecked((int)0x80010108) && Browser.CoreWebView2 == null)
        {
            DesktopDiagnostics.Report("WARNING", "WEBVIEW_START_RETRY", "图形渲染内核启动连接中断，正在重新初始化");
            await Task.Delay(450);
            if (_closing) return;
            await InitializeBrowserAsync(profile);
        }
    }

    private async Task StartAsync()
    {
        if (_closing || _starting) return;
        _starting = true;
        try
        {
            var root = ProjectRoot;
            var script = Path.Combine(root, "server", "main.py");
            _port = FreePort();
            _diagnosticKey = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            var psi = new ProcessStartInfo
            {
                FileName = File.Exists(Path.Combine(root, "runtime", "python", "python.exe"))
                    ? Path.Combine(root, "runtime", "python", "python.exe")
                    : (Environment.GetEnvironmentVariable("GEOWORKSPACE_PYTHON") ?? "python"),
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                RedirectStandardOutput = true
            };
            psi.Environment["GEOWORKSPACE_DIAG_KEY"] = _diagnosticKey;
            psi.Environment.Remove("PYTHONPATH");
            psi.Environment.Remove("PYTHONHOME");
            psi.Environment["PYTHONNOUSERSITE"] = "1";
            psi.Environment["PYTHONDONTWRITEBYTECODE"] = "1";
            var embeddedHome = Path.Combine(root, "runtime", "python");
            if (File.Exists(Path.Combine(embeddedHome, "python.exe")))
                psi.Environment["PYTHONHOME"] = embeddedHome;

            var localSettings = Path.Combine(root, "geoworkspace.local.json");
            if (File.Exists(localSettings) &&
                (!psi.Environment.TryGetValue("ZERO_DATA_ROOT", out var inheritedDataRoot) ||
                 string.IsNullOrWhiteSpace(inheritedDataRoot)))
            {
                using var json = JsonDocument.Parse(File.ReadAllText(localSettings));
                if (json.RootElement.TryGetProperty("zeroDataRoot", out var setting) &&
                    setting.ValueKind == JsonValueKind.String &&
                    !string.IsNullOrWhiteSpace(setting.GetString()))
                {
                    var indexHome = Path.GetFullPath(setting.GetString()!);
                    Directory.CreateDirectory(indexHome);
                    psi.Environment["ZERO_DATA_ROOT"] = indexHome;
                }
            }
            psi.Environment["GEOWORKSPACE_DIAGNOSTICS_DIR"] =
                Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "logs"));
            psi.ArgumentList.Add("-u");
            psi.ArgumentList.Add(script);
            psi.ArgumentList.Add("--port");
            psi.ArgumentList.Add(_port.ToString());

            _python = Process.Start(psi) ?? throw new InvalidOperationException("本地计算服务启动失败");
            try { _pythonJob = WindowsChildJob.Attach(_python); }
            catch (Exception ex)
            {
                DesktopDiagnostics.Report("WARNING", "WINDOWS_CHILD_JOB_UNAVAILABLE", ex.Message);
            }
            if (_closing) { StopProcess(); return; }
            _python.OutputDataReceived += (_, _) => { };
            _python.ErrorDataReceived += (_, e) =>
            {
                if (!string.IsNullOrWhiteSpace(e.Data))
                    DesktopDiagnostics.Report("ERROR", "PYTHON_STDERR", e.Data);
            };
            _python.BeginOutputReadLine();
            _python.BeginErrorReadLine();

            // Parallel startup: initialize WebView2 concurrently while Python boots.
            var profile = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "GeoWorkspaceStudio", "WebView2");
            Directory.CreateDirectory(profile);
            var browserInitTask = InitializeBrowserSafelyAsync(profile);

            var url = $"http://127.0.0.1:{_port}";
            bool ready = false;
            for (int i = 0; i < 120; i++)
            {
                if (_closing) { StopProcess(); return; }
                if (_python.HasExited)
                    throw new InvalidOperationException("本地计算服务意外退出，请检查本地运行环境");
                try
                {
                    var response = await _client.GetAsync(url + "/api/health");
                    ready = response.IsSuccessStatusCode;
                    if (ready) break;
                }
                catch (HttpRequestException) { }
                catch (TaskCanceledException) { }
                await Task.Delay(100);
            }
            if (!ready) throw new TimeoutException("本地 GIS 服务未能启动");
            UpdateStartupStep(1, "已就绪", done: true, active: false);
            DesktopDiagnostics.Start(Dispatcher, url, _diagnosticKey);
            DesktopDiagnostics.Report("INFO", "DESKTOP_START", "本地计算服务已就绪，同步等待图形渲染内核初始化");

            SetLoadingStatus("正在加载工作站登录界面…");
            await browserInitTask;
            if (_closing) { StopProcess(); return; }
            UpdateStartupStep(2, "已就绪", done: true, active: false);
            UpdateStartupStep(3, "加载中…", done: false, active: true);
            var browserCore = Browser.CoreWebView2 ?? throw new InvalidOperationException("图形渲染内核初始化未完成");
            browserCore.Settings.AreDevToolsEnabled = true;
            Browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            await Browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                "document.documentElement.classList.add('zg-desktop-host');");
            Browser.CoreWebView2.WebMessageReceived += (_, e) =>
            {
                try
                {
                    using var payload = JsonDocument.Parse(e.WebMessageAsJson);
                    var obj = payload.RootElement;
                    if (obj.ValueKind != JsonValueKind.Object) return;
                    if (!obj.TryGetProperty("type", out var kind) ||
                        kind.ValueKind != JsonValueKind.String) return;
                    var msgType = kind.GetString();
                    if (msgType == "zg-auth-state")
                    {
                        if (obj.TryGetProperty("authenticated", out var active) &&
                            (active.ValueKind == JsonValueKind.True ||
                             active.ValueKind == JsonValueKind.False))
                            ApplyWorkspaceMode(active.GetBoolean());
                        return;
                    }
                    if (msgType == "zg-login-ready")
                    {
                        UpdateStartupStep(3, "已就绪", done: true, active: false);
                        EnterLoginWindowMode();
                        SyncWebChromeState();
                        return;
                    }
                    if (msgType == "zg-entrance-painted")
                    {
                        RevealBrowserFromLoadingCover();
                        return;
                    }
                    if (msgType == "zg-project-close-ack")
                    {
                        if (_desktopClosePending &&
                            obj.TryGetProperty("nonce", out var ackNonce) &&
                            ackNonce.ValueKind == JsonValueKind.String &&
                            String.Equals(ackNonce.GetString(), _desktopCloseNonce,
                                StringComparison.Ordinal))
                        {
                            _desktopCloseAcked = true;
                        }
                        return;
                    }
                    if (msgType == "zg-project-close-response")
                    {
                        if (!_desktopClosePending || !_workspaceAuthenticated ||
                            !obj.TryGetProperty("nonce", out var received) ||
                            received.ValueKind != JsonValueKind.String ||
                            !String.Equals(received.GetString(), _desktopCloseNonce,
                                StringComparison.Ordinal))
                            return;
                        _desktopClosePending = false;
                        _desktopCloseNonce = "";
                        if (obj.TryGetProperty("approved", out var approved) &&
                            approved.ValueKind == JsonValueKind.True)
                        {
                            _desktopCloseApproved = true;
                            _ = BeginGracefulExitAsync("desktop_window_close");
                        }
                        return;
                    }
                    if (msgType == "zg-window-action")
                    {
                        if (obj.TryGetProperty("action", out var action) &&
                            action.ValueKind == JsonValueKind.String)
                            OnWebWindowAction(action.GetString());
                        return;
                    }
                    if (msgType != "gw-theme") return;
                    if (!obj.TryGetProperty("value", out var value) ||
                        value.ValueKind != JsonValueKind.String) return;
                    var theme = value.GetString();
                    if (theme == "light" || theme == "dark")
                        ApplyTitlebarTheme(theme == "dark");
                }
                catch (JsonException) { /* Ignore unrelated WebView messages. */ }
            };

            Browser.CoreWebView2.ProcessFailed += (_, e) =>
                DesktopDiagnostics.Report("ERROR", "WEBVIEW_PROCESS_FAILED", e.ProcessFailedKind.ToString());
            Browser.CoreWebView2.NavigationCompleted += (_, e) =>
            {
                if (!e.IsSuccess)
                {
                    DesktopDiagnostics.Report("ERROR", "WEBVIEW_NAVIGATION_FAILED", e.WebErrorStatus.ToString());
                    EnterLoginWindowMode();
                }
                else
                {
                    ArmInitialLoginRevealFallback();
                }
                SyncWebChromeState();
            };
            Browser.CoreWebView2.NavigationStarting += (_, e) =>
            {
                if (!e.Uri.StartsWith(url + "/", StringComparison.OrdinalIgnoreCase) &&
                    !e.Uri.Equals(url, StringComparison.OrdinalIgnoreCase))
                {
                    e.Cancel = true;
                }
            };
            if (_closing) { StopProcess(); return; }
            Browser.CoreWebView2.Navigate(url);
        }
        catch (Exception ex)
        {
            if (_closing) { StopProcess(); return; }
            DesktopDiagnostics.Report("CRITICAL", "DESKTOP_START_FAILED", ex.Message);
            SetLoadingStatus("启动失败：" + ex.Message);
            MessageBox.Show(ex.Message, "ZEROGIS", MessageBoxButton.OK, MessageBoxImage.Error);
            StopProcess();
        }
    }

    private async Task RenderExitFrameAsync()
    {
        await Dispatcher.InvokeAsync(() => { }, DispatcherPriority.Render);
        await Task.Yield();
    }

    private async Task BeginGracefulExitAsync(string reason)
    {
        if (_exitInProgress || _exitCompleted) return;
        _exitInProgress = true;
        _closing = true;
        if (Interlocked.Exchange(ref _stopped, 1) != 0)
        {
            _exitCompleted = true;
            Close();
            return;
        }

        ExitProgressWindow? exitWindow = null;
        try
        {
            exitWindow = new ExitProgressWindow(_isDarkTheme);
            if (IsVisible && WindowState != WindowState.Minimized)
            {
                exitWindow.Owner = this;
                exitWindow.WindowStartupLocation = WindowStartupLocation.CenterOwner;
            }
            else
            {
                exitWindow.WindowStartupLocation = WindowStartupLocation.CenterScreen;
            }
            IsEnabled = false;
            exitWindow.Begin(4);
            exitWindow.Show();
            await RenderExitFrameAsync();

            // Stage 1: Project & client state confirmed
            exitWindow.UpdateStage(1, 0, "核对工程与客户端状态",
                "确认工程保存状态并暂停工作站界面交互");
            await RenderExitFrameAsync();
            exitWindow.UpdateStage(1, 1, "核对工程与客户端状态",
                "工程与客户端状态已确认");

            // Stage 2: Release WebView2 & desktop window hooks
            exitWindow.UpdateStage(2, 1, "释放渲染内核与桌面监听",
                "正在关闭 WebView2 渲染实例并移除窗口钩子");
            await RenderExitFrameAsync();
            CleanupDesktopShellResources();
            exitWindow.UpdateStage(2, 2, "释放渲染内核与桌面监听",
                "渲染内核与桌面窗口监听已释放");
            await RenderExitFrameAsync();

            // Stage 3: Request Python backend graceful shutdown
            exitWindow.UpdateStage(3, 2, "停止后台任务与原生 GIS 进程",
                "正在通知本地后端优雅回收 GDAL / QGIS 与编辑临时层");
            await RenderExitFrameAsync();
            await Task.Run(() => RequestBackendGracefulShutdown(reason));
            exitWindow.UpdateStage(3, 3, "停止后台任务与原生 GIS 进程",
                "已向本地后端发送优雅退出指令");
            await RenderExitFrameAsync();

            // Stage 4: Wait for backend process exit & log flush
            exitWindow.UpdateStage(4, 3, "确认子进程退出与日志落盘",
                "正在等待后端服务正常退出并清理作业对象");
            await RenderExitFrameAsync();
            var gracefulExit = await Task.Run(WaitAndCleanupBackendProcess);

            exitWindow.Finish(gracefulExit);
            await RenderExitFrameAsync();
            await Task.Delay(140);
        }
        catch
        {
            try { CleanupDesktopShellResources(); } catch { }
            try { RequestBackendGracefulShutdown(reason); } catch { }
            try { WaitAndCleanupBackendProcess(); } catch { }
        }
        finally
        {
            if (exitWindow != null)
            {
                try
                {
                    exitWindow.AllowClose();
                    exitWindow.Close();
                }
                catch { }
            }
            _exitCompleted = true;
            try { Close(); } catch { }
        }
    }

    private void RequestBackendGracefulShutdown(string reason = "desktop_window_close")
    {
        if (_python is not { HasExited: false } || _port <= 0 || string.IsNullOrEmpty(_diagnosticKey))
            return;
        try
        {
            using var shutdownClient = new HttpClient { Timeout = TimeSpan.FromMilliseconds(1200) };
            using var request = new HttpRequestMessage(HttpMethod.Post,
                $"http://127.0.0.1:{_port}/api/desktop/shutdown");
            request.Headers.TryAddWithoutValidation("X-GeoWorkspace-Diagnostic-Key", _diagnosticKey);
            var body = JsonSerializer.Serialize(new { reason });
            request.Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");
            using var response = shutdownClient.Send(request);
        }
        catch
        {
            /* Backend may already be exiting or unreachable; bounded WaitForExit + Kill fallback handles it. */
        }
    }

    private void CleanupDesktopShellResources()
    {
        DesktopDiagnostics.Stop();
        try
        {
            if (_hwndSource != null)
            {
                _hwndSource.RemoveHook(HandleNativeWindowMessage);
                _hwndSource = null;
            }
            if (_loginRegionActive)
            {
                var hwnd = new WindowInteropHelper(this).Handle;
                if (hwnd != IntPtr.Zero) SetWindowRgn(hwnd, IntPtr.Zero, false);
                _loginRegionActive = false;
            }
        }
        catch { /* Window handle may already be destroyed. */ }
        try { Browser.Dispose(); }
        catch { /* WebView2 runtime may already be exiting. */ }
    }

    private bool WaitAndCleanupBackendProcess()
    {
        var gracefulExit = true;
        try
        {
            if (_python is { HasExited: false })
            {
                if (!_python.WaitForExit(2500) && !_python.HasExited)
                {
                    gracefulExit = false;
                    _python.Kill(entireProcessTree: true);
                    _python.WaitForExit(1500);
                }
            }
        }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        finally
        {
            try { _pythonJob?.Dispose(); } catch { }
            try { _python?.Dispose(); } catch { }
            try { _client.Dispose(); } catch { }
        }
        return gracefulExit;
    }

    private void StopProcess()
    {
        if (Interlocked.Exchange(ref _stopped, 1) != 0) return;
        CleanupDesktopShellResources();
        RequestBackendGracefulShutdown("desktop_window_close");
        WaitAndCleanupBackendProcess();
    }
}
