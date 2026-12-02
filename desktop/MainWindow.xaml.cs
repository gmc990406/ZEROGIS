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
using Microsoft.Web.WebView2.Core;

namespace GeoWorkspaceStudio;

public partial class MainWindow : Window
{
    private Process? _python;
    private WindowsChildJob? _pythonJob;
    private bool _closing;
    private bool _starting;
    private bool _desktopClosePending;
    private bool _desktopCloseApproved;
    private string _desktopCloseNonce = "";
    private bool _workspaceAuthenticated;
    private bool _loginRegionActive;
    private bool _initialSplashDismissed;
    private SplashWindow? _splash;
    private int _workspaceTransitionVersion;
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
    // Comparing the two caused maximize ACK to time out on scaled displays.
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
        // Relative offset from selected monitor also supports taskbars docked
        // left/top and monitors with negative virtual-screen coordinates.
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
        // Native WPF login caption follows the same two-mode theme.
        if (LoginCaption != null)
        {
            LoginCaption.Background = new SolidColorBrush(isDark ? Color.FromRgb(18, 33, 48) : Color.FromRgb(241, 247, 251));
            LoginCaption.BorderBrush = new SolidColorBrush(isDark ? Color.FromRgb(44, 70, 87) : Color.FromRgb(200, 216, 227));
            LoginCaptionTitle.Foreground = new SolidColorBrush(isDark ? Color.FromRgb(231, 245, 253) : Color.FromRgb(24, 63, 89));
            LoginCaptionSubtitle.Foreground = new SolidColorBrush(isDark ? Color.FromRgb(154, 187, 204) : Color.FromRgb(105, 135, 154));
            var actionBrush = new SolidColorBrush(isDark ? Color.FromRgb(229, 245, 253) : Color.FromRgb(49, 83, 106));
            LoginMinimizeButton.Foreground = actionBrush;
            LoginCloseButton.Foreground = actionBrush;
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
        // Every corner has the SAME radius; never enable AllowsTransparency
        // because it breaks WPF WebView2 composition/airspace.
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
        _splash = new SplashWindow();
        _splash.Closed += (_, _) => { if (!_initialSplashDismissed && !_closing) Close(); };
        _splash.Show();
        // Windows WindowChrome retains resize borders, snap and taskbar-safe
        // maximization while suppressing the duplicated OS caption row.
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
            // Hook at native creation, before Windows performs a maximize.
            // Do not emulate taskbar padding inside HTML/CSS.
            if (PresentationSource.FromVisual(this) is HwndSource source)
                source.AddHook(HandleNativeWindowMessage);
            ApplyTitlebarTheme(false);
            UpdateWindowCornerRegion();
        };
        Loaded += async (_, _) => await StartAsync();
        Closing += OnClosingWithProjectGuard;
    }

    // Both the WPF titlebar and the WebView titlebar pass the same unsaved-project
    // guard. The existing ZEROGIS dialog chooses Save / Discard / Cancel.
    private async void OnClosingWithProjectGuard(object? sender,
        System.ComponentModel.CancelEventArgs e)
    {
        if (_closing || _desktopCloseApproved ||
            !_workspaceAuthenticated || Browser?.CoreWebView2 == null)
        {
            _closing = true;
            StopProcess();
            return;
        }
        e.Cancel = true;
        if (_desktopClosePending) return;
        _desktopClosePending = true;
        _desktopCloseNonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
        var nonce = JsonSerializer.Serialize(_desktopCloseNonce);
        var js = "(async()=>{let approved=false;" +
            "try{approved=(await window.GWProject?.requestHostClose?.())===true;}catch(e){}" +
            "window.chrome?.webview?.postMessage({type:'zg-project-close-response'," +
            "nonce:" + nonce + ",approved:approved});})();";
        try
        {
            await Browser.CoreWebView2.ExecuteScriptAsync(js);
        }
        catch (Exception ex)
        {
            _desktopClosePending = false;
            _desktopCloseNonce = "";
            DesktopDiagnostics.Report("ERROR", "PROJECT_CLOSE_GUARD", ex.Message);
        }
    }

    private void LoginCaption_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ClickCount == 1 && e.OriginalSource is not Button)
        {
            try { DragMove(); } catch (InvalidOperationException) { }
        }
    }

    private void LoginMinimize_Click(object sender, RoutedEventArgs e) =>
        WindowState = WindowState.Minimized;

    private void LoginClose_Click(object sender, RoutedEventArgs e) => Close();

    private void EnterLoginWindowMode()
    {
        if (_closing || _workspaceAuthenticated || _initialSplashDismissed) return;
        _initialSplashDismissed = true;
        MinWidth = 860;
        MinHeight = 560;
        Width = 990;
        Height = 640;
        Left = SystemParameters.WorkArea.Left +
               Math.Max(0, (SystemParameters.WorkArea.Width - Width) / 2);
        Top = SystemParameters.WorkArea.Top +
              Math.Max(0, (SystemParameters.WorkArea.Height - Height) / 2);
        ShowInTaskbar = true;
        LoginHeaderRow.Height = new GridLength(38);
        LoginCaption.Visibility = Visibility.Visible;
        Browser.Visibility = Visibility.Visible;
        LoadingCover.Visibility = Visibility.Collapsed;
        ShowInTaskbar = true;
        CloseSplash();
        UpdateWindowCornerRegion();
        Activate();
        CloseSplash();
    }

    private void CloseSplash()
    {
        var s = _splash;
        _splash = null;
        if (s != null)
        {
            try { s.Close(); } catch { }
        }
    }

    // Before auth: compact frameless login with WPF controls.
    // After auth: frameless *maximized* GIS workstation with three web controls.
    // The old native SingleBorderWindow titlebar is intentionally never used.
    private void ApplyWorkspaceMode(bool authenticated)
    {
        if (_closing) return;
        _workspaceAuthenticated = authenticated;
        _initialSplashDismissed = true;
        MinWidth = 860;
        MinHeight = 560;
        Browser.Visibility = Visibility.Visible;
        LoadingCover.Visibility = Visibility.Collapsed;
        ShowInTaskbar = true;
        CloseSplash();
        int transition = ++_workspaceTransitionVersion;
        if (authenticated)
        {
            // Reset login's rounded clipping BEFORE the Win32 maximize transition.
            UpdateWindowCornerRegion();
            LoginCaption.Visibility = Visibility.Collapsed;
            LoginHeaderRow.Height = new GridLength(0);
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.CanResize;
            // No interim restore-size assignment while the window is visible.
            // Keep the existing restore bounds until native maximize finishes.
            WindowState = WindowState.Maximized;
            _ = ConfirmWorkspaceMaximizedAsync(transition);
        }
        else
        {
            WindowState = WindowState.Normal;
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            Width = 990;
            Height = 640;
            Left = SystemParameters.WorkArea.Left +
                   Math.Max(0, (SystemParameters.WorkArea.Width - Width) / 2);
            Top = SystemParameters.WorkArea.Top +
                  Math.Max(0, (SystemParameters.WorkArea.Height - Height) / 2);
            LoginHeaderRow.Height = new GridLength(38);
            LoginCaption.Visibility = Visibility.Visible;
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
        // Compare physical pixels to physical pixels on the actual monitor,
        // including multi-display and 125%/150% per-monitor DPI configurations.
        // The old >= size check accepted a window covering the Windows taskbar.
        const int tolerance = 8; // physical pixels for invisible Chrome borders
        return Math.Abs(rectangle.Left - info.Work.Left) <= tolerance &&
               Math.Abs(rectangle.Top - info.Work.Top) <= tolerance &&
               Math.Abs(rectangle.Right - info.Work.Right) <= tolerance &&
               Math.Abs(rectangle.Bottom - info.Work.Bottom) <= tolerance;
    }

    // The browser must never reveal the GIS surface until the native host
    // has finished expanding from the small login window to the monitor.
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
            await Task.Delay(40);
        }
        DesktopDiagnostics.Report("ERROR", "WORKSPACE_MAXIMIZE_TIMEOUT",
            $"窗口扩展未完成：{ActualWidth:0}x{ActualHeight:0}，状态={WindowState}");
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
        // Only a signed-in local WebView2 document can operate the host window.
        if (_closing || !_workspaceAuthenticated) return;
        switch (action)
        {
            case "minimize":
                WindowState = WindowState.Minimized;
                break;
            case "toggle-maximize":
                WindowState = WindowState == WindowState.Maximized
                    ? WindowState.Normal : WindowState.Maximized;
                break;
            case "close":
                Close();
                break;
            case "drag":
                if (WindowState == WindowState.Maximized)
                {
                    // Windows non-client caption drag handles restore/snap.
                }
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
            // During development, desktop/bin/Debug/net9.0-windows -> project root.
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

    private async Task StartAsync()
    {
        if (_closing || _starting) return;
        _starting = true;
        try
        {
            var root = ProjectRoot;
            var script = Path.Combine(root, "server", "main.py");
            _port = FreePort();
            // One private capability per WPF-launched Python child; never expose to WebView2.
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
            // The published runtime must not import user/site packages from
            // another installation (particularly the read-only python_code).
            psi.Environment.Remove("PYTHONPATH");
            psi.Environment.Remove("PYTHONHOME");
            psi.Environment["PYTHONNOUSERSITE"] = "1";
            psi.Environment["PYTHONDONTWRITEBYTECODE"] = "1";
            var embeddedHome = Path.Combine(root, "runtime", "python");
            if (File.Exists(Path.Combine(embeddedHome, "python.exe")))
                psi.Environment["PYTHONHOME"] = embeddedHome;
            // Optional local machine configuration points persistent index
            // sidecars at ZERO-Data, without ever writing into the source GDB.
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
            // Single authoritative log store lives beside the running EXE, not AppData.
            psi.Environment["GEOWORKSPACE_DIAGNOSTICS_DIR"] =
                Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "logs"));
            psi.ArgumentList.Add("-u");
            psi.ArgumentList.Add(script);
            psi.ArgumentList.Add("--port");
            psi.ArgumentList.Add(_port.ToString());

            _python = Process.Start(psi) ?? throw new InvalidOperationException("Python 服务启动失败");
            try { _pythonJob = WindowsChildJob.Attach(_python); }
            catch (Exception ex)
            {
                // Existing Kill(entireProcessTree:true) still runs on shutdown.
                DesktopDiagnostics.Report("WARNING", "WINDOWS_CHILD_JOB_UNAVAILABLE", ex.Message);
            }
            if (_closing) { StopProcess(); return; }
            // Read pipes asynchronously so the child process cannot block on a full pipe.
            _python.OutputDataReceived += (_, _) => { }; // Python owns structured stdout logs.
            _python.ErrorDataReceived += (_, e) =>
            {
                if (!string.IsNullOrWhiteSpace(e.Data))
                    DesktopDiagnostics.Report("ERROR", "PYTHON_STDERR", e.Data);
            };
            _python.BeginOutputReadLine();
            _python.BeginErrorReadLine();

            var url = $"http://127.0.0.1:{_port}";
            bool ready = false;
            for (int i = 0; i < 90; i++)
            {
                if (_python.HasExited)
                    throw new InvalidOperationException("Python 服务意外退出，检查 Python 3.12 环境");
                try
                {
                    var response = await _client.GetAsync(url + "/api/health");
                    ready = response.IsSuccessStatusCode;
                    if (ready) break;
                }
                catch (HttpRequestException) { }
                catch (TaskCanceledException) { }
                await Task.Delay(150);
            }
            if (!ready) throw new TimeoutException("本地 GIS 服务未能启动");
            DesktopDiagnostics.Start(Dispatcher, url, _diagnosticKey);
            DesktopDiagnostics.Report("INFO", "DESKTOP_START", "本地 Python 后端已就绪，开始初始化 WebView2");

            _splash?.SetStatus("正在初始化 WebView2…");
            var profile = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "GeoWorkspaceStudio", "WebView2");
            Directory.CreateDirectory(profile);
            try
            {
                await InitializeBrowserAsync(profile);
            }
            catch (COMException ex) when (!_closing && ex.HResult == unchecked((int)0x80010108) && Browser.CoreWebView2 == null)
            {
                DesktopDiagnostics.Report("WARNING", "WEBVIEW_START_RETRY", "WebView2 启动连接中断，正在重新初始化");
                await Task.Delay(450);
                if (_closing) { StopProcess(); return; }
                await InitializeBrowserAsync(profile);
            }
            if (_closing) { StopProcess(); return; }
            var browserCore = Browser.CoreWebView2 ?? throw new InvalidOperationException("WebView2 初始化未完成");
            browserCore.Settings.AreDevToolsEnabled = true;
            Browser.CoreWebView2.Settings.IsStatusBarEnabled = false;
            // Only real desktop WebView2 receives the integrated window controls.
            await Browser.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(
                "document.documentElement.classList.add('zg-desktop-host');");
            // Synchronize WPF chrome with the authoritative WebView2 theme.
            Browser.CoreWebView2.WebMessageReceived += (_, e) =>
            {
                try
                {
                    using var payload = JsonDocument.Parse(e.WebMessageAsJson);
                    var obj = payload.RootElement;
                    if (obj.ValueKind != JsonValueKind.Object) return;
                    if (!obj.TryGetProperty("type", out var kind) ||
                        kind.ValueKind != JsonValueKind.String) return;
                    if (kind.GetString() == "zg-auth-state")
                    {
                        if (obj.TryGetProperty("authenticated", out var active) &&
                            (active.ValueKind == JsonValueKind.True ||
                             active.ValueKind == JsonValueKind.False))
                            ApplyWorkspaceMode(active.GetBoolean());
                        return;
                    }
                    if (kind.GetString() == "zg-project-close-response")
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
                            Close();
                        }
                        return;
                    }
                    if (kind.GetString() == "zg-window-action")
                    {
                        if (obj.TryGetProperty("action", out var action) &&
                            action.ValueKind == JsonValueKind.String)
                            OnWebWindowAction(action.GetString());
                        return;
                    }
                    if (kind.GetString() != "gw-theme") return;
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
                EnterLoginWindowMode();
                SyncWebChromeState();
                if (!e.IsSuccess)
                    DesktopDiagnostics.Report("ERROR", "WEBVIEW_NAVIGATION_FAILED", e.WebErrorStatus.ToString());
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
            _splash?.SetStatus("启动失败：" + ex.Message);
            MessageBox.Show(ex.Message, "ZEROGIS", MessageBoxButton.OK, MessageBoxImage.Error);
            StopProcess();
        }
    }

    private void StopProcess()
    {
        if (Interlocked.Exchange(ref _stopped, 1) != 0) return;
        DesktopDiagnostics.Report("INFO", "DESKTOP_SHUTDOWN",
            "ZEROGIS 正在释放本应用创建的工作进程");
        DesktopDiagnostics.Stop();
        try { Dispatcher.BeginInvoke(CloseSplash); } catch { }
        try { Browser.Dispose(); }
        catch { /* WebView2 runtime may already be exiting. */ }
        try
        {
            if (_python is { HasExited: false })
            {
                _python.Kill(entireProcessTree: true);
                _python.WaitForExit(2000);
            }
        }
        catch (InvalidOperationException) { }
        catch (System.ComponentModel.Win32Exception) { }
        finally
        {
            // The Windows Job Object also kills descendants already detached
            // from the direct parent, without affecting unrelated processes.
            try { _pythonJob?.Dispose(); } catch { }
            try { _python?.Dispose(); } catch { }
            _client.Dispose();
        }
    }

}
