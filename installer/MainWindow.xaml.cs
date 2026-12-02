using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using Microsoft.Win32;

namespace ZeroGisInstaller;

public partial class MainWindow : Window
{
    private const string AppName = "ZEROGIS";
    private const string UninstallRegPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\ZEROGIS";
    private const string LocalManifestName = ".zerogis-manifest.json";

    private PackageManifest? _manifest;
    private string _selfExePath = "";
    private bool _isInstalling;
    private bool _vcInstalled;
    private bool _wv2Installed;
    private bool _isPatchMode;
    private string? _existingInstallDir;
    private string? _existingVersion;
    private string _finalInstallDir = "";
    private bool _silentMode;

    public MainWindow()
    {
        InitializeComponent();
        Loaded += OnLoaded;
    }

    private async void OnLoaded(object sender, RoutedEventArgs e)
    {
        _selfExePath = Environment.ProcessPath ?? Process.GetCurrentProcess().MainModule?.FileName ?? "";

        string? cliDir = null;
        var args = Environment.GetCommandLineArgs().Skip(1).ToArray();
        foreach (var arg in args)
        {
            if (arg.Equals("/S", StringComparison.OrdinalIgnoreCase) || arg.Equals("--silent", StringComparison.OrdinalIgnoreCase))
                _silentMode = true;
            else if (arg.StartsWith("/D=", StringComparison.OrdinalIgnoreCase))
                cliDir = arg.Substring(3).Trim('"');
        }

        await Task.Run(() =>
        {
            _manifest = TryReadManifest(_selfExePath);
            _vcInstalled = IsVcRedistInstalled();
            _wv2Installed = IsWebView2Installed();
            (_existingInstallDir, _existingVersion) = DetectExistingInstall();
        });

        _isPatchMode = string.Equals(_manifest?.PackageKind, "patch", StringComparison.OrdinalIgnoreCase);

        if (!string.IsNullOrWhiteSpace(cliDir))
            InstallDirBox.Text = cliDir;
        else if (!string.IsNullOrWhiteSpace(_existingInstallDir) && Directory.Exists(_existingInstallDir))
            InstallDirBox.Text = _existingInstallDir;

        if (_manifest != null)
        {
            if (_isPatchMode)
            {
                string baseTag = string.IsNullOrWhiteSpace(_manifest.BaseVersion) ? "旧版" : $"v{_manifest.BaseVersion}";
                VersionBadgeText.Text = $"{baseTag} → v{_manifest.Version} 增量包";
                HeaderSubtitleText.Text = $"仅更新变更文件（{_manifest.Files.Count} 项更新），保留个人数据";
                BtnInstall.Content = "立即增量更新";
            }
            else if (!string.IsNullOrWhiteSpace(_existingVersion))
            {
                VersionBadgeText.Text = $"v{_manifest.Version} 离线版";
                HeaderSubtitleText.Text = $"检测到已安装 v{_existingVersion} · 自动跳过未变更文件，极速升级";
                BtnInstall.Content = "立即增量升级";
            }
            else
            {
                VersionBadgeText.Text = $"v{_manifest.Version} 离线版";
            }
        }

        UpdateDiskSpace();

        if (_silentMode)
        {
            Hide();
            bool ok = await RunInstallAsync(InstallDirBox.Text.Trim(), !_isPatchMode, !_isPatchMode);
            Environment.Exit(ok ? 0 : 1);
        }
    }

    private void TitleBar_MouseLeftButtonDown(object sender, MouseButtonEventArgs e)
    {
        if (e.ChangedButton == MouseButton.Left)
            DragMove();
    }

    private void BtnMinimize_Click(object sender, RoutedEventArgs e) => WindowState = WindowState.Minimized;

    private void BtnClose_Click(object sender, RoutedEventArgs e)
    {
        if (_isInstalling)
        {
            var r = System.Windows.MessageBox.Show("正在执行安装/更新，确定要中止吗？", "确认退出", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (r != MessageBoxResult.Yes) return;
        }
        Close();
    }

    private void BtnBrowse_Click(object sender, RoutedEventArgs e)
    {
        using var dlg = new System.Windows.Forms.FolderBrowserDialog
        {
            Description = _isPatchMode ? "选择已安装的 ZEROGIS 目录" : "选择 ZEROGIS 安装目录",
            UseDescriptionForTitle = true,
            SelectedPath = Directory.Exists(InstallDirBox.Text) ? InstallDirBox.Text : @"C:\Program Files"
        };
        if (dlg.ShowDialog() == System.Windows.Forms.DialogResult.OK)
        {
            string selected = dlg.SelectedPath;
            if (!_isPatchMode && !selected.TrimEnd('\\').EndsWith("ZEROGIS", StringComparison.OrdinalIgnoreCase))
                selected = Path.Combine(selected, "ZEROGIS");
            InstallDirBox.Text = selected;
        }
    }

    private void InstallDirBox_TextChanged(object sender, System.Windows.Controls.TextChangedEventArgs e)
    {
        if (IsLoaded) UpdateDiskSpace();
    }

    private void UpdateDiskSpace()
    {
        try
        {
            string path = InstallDirBox.Text.Trim();
            if (string.IsNullOrWhiteSpace(path))
            {
                PathWarningText.Text = "请输入有效的安装路径。";
                PathWarningText.Visibility = Visibility.Visible;
                BtnInstall.IsEnabled = false;
                return;
            }
            string? root = Path.GetPathRoot(Path.GetFullPath(path));
            if (string.IsNullOrEmpty(root)) throw new Exception("无效路径");
            var drive = new DriveInfo(root);
            double freeGb = drive.AvailableFreeSpace / 1073741824.0;
            double needGb = _manifest != null
                ? (_isPatchMode ? Math.Max(0.05, (_manifest.TotalRawBytes / 1073741824.0) + 0.05) : Math.Max(0.5, (_manifest.TotalRawBytes / 1073741824.0) + 0.35))
                : 1.8;

            DiskSpaceText.Text = _isPatchMode
                ? $"增量约 {Math.Max(1, _manifest?.TotalRawBytes / 1048576.0 ?? 1):0.0} MB · 可用 {freeGb:0.0} GB"
                : $"需约 {needGb:0.1} GB · 可用 {freeGb:0.0} GB";

            if (_isPatchMode && !File.Exists(Path.Combine(path, "GeoWorkspaceStudio.exe")))
            {
                PathWarningText.Text = "该目录下未找到 GeoWorkspaceStudio.exe，请选择已安装的 ZEROGIS 目录。";
                PathWarningText.Visibility = Visibility.Visible;
                BtnInstall.IsEnabled = false;
                return;
            }

            if (freeGb < needGb)
            {
                PathWarningText.Text = $"磁盘空间不足（需要至少 {needGb:0.1} GB），请更换磁盘。";
                PathWarningText.Visibility = Visibility.Visible;
                BtnInstall.IsEnabled = false;
            }
            else
            {
                PathWarningText.Visibility = Visibility.Collapsed;
                BtnInstall.IsEnabled = true;
            }
        }
        catch
        {
            DiskSpaceText.Text = "无法检测目标磁盘";
            PathWarningText.Text = "安装路径格式无效，请重新选择。";
            PathWarningText.Visibility = Visibility.Visible;
            BtnInstall.IsEnabled = false;
        }
    }

    private async void BtnInstall_Click(object sender, RoutedEventArgs e)
    {
        string targetDir = InstallDirBox.Text.Trim();
        bool createDesktop = ChkDesktopShortcut.IsChecked == true;
        bool createStartMenu = ChkStartMenuShortcut.IsChecked == true;

        if (_manifest == null)
        {
            System.Windows.MessageBox.Show("当前程序未包含数据包，请使用完整的安装包或增量更新包运行。", "数据包缺失", MessageBoxButton.OK, MessageBoxImage.Error);
            return;
        }

        var running = Process.GetProcessesByName("GeoWorkspaceStudio");
        if (running.Length > 0)
        {
            var r = System.Windows.MessageBox.Show("检测到 ZEROGIS 正在运行，是否自动关闭并继续更新/安装？", "程序正在运行", MessageBoxButton.YesNo, MessageBoxImage.Question);
            if (r != MessageBoxResult.Yes) return;
            foreach (var p in running)
            {
                try { p.Kill(true); p.WaitForExit(3000); } catch { }
            }
        }

        _isInstalling = true;
        PageSetup.Visibility = Visibility.Collapsed;
        PageProgress.Visibility = Visibility.Visible;
        BtnClose.IsEnabled = false;
        HeaderSubtitleText.Text = _isPatchMode ? "正在应用增量更新，请稍候..." : "正在离线安装，请稍候...";

        bool ok = await RunInstallAsync(targetDir, createDesktop, createStartMenu);

        _isInstalling = false;
        BtnClose.IsEnabled = true;

        if (ok)
        {
            _finalInstallDir = targetDir;
            DonePathText.Text = targetDir;
            HeaderSubtitleText.Text = _isPatchMode
                ? $"已成功增量更新至 v{_manifest.Version}"
                : "安装已完成，双击桌面快捷方式即可使用";
            PageProgress.Visibility = Visibility.Collapsed;
            PageDone.Visibility = Visibility.Visible;
        }
        else
        {
            HeaderSubtitleText.Text = "桌面空间数据工作站 · 无需联网，装完即用";
            PageProgress.Visibility = Visibility.Collapsed;
            PageSetup.Visibility = Visibility.Visible;
        }
    }

    private void BtnFinish_Click(object sender, RoutedEventArgs e)
    {
        if (ChkLaunchAfterFinish.IsChecked == true && !string.IsNullOrEmpty(_finalInstallDir))
        {
            string exe = Path.Combine(_finalInstallDir, "GeoWorkspaceStudio.exe");
            if (File.Exists(exe))
            {
                try
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = exe,
                        WorkingDirectory = _finalInstallDir,
                        UseShellExecute = true
                    });
                }
                catch { }
            }
        }
        Close();
    }

    private void SetProgress(double percent, string detail, string? title = null)
    {
        if (_silentMode) return;
        Dispatcher.Invoke(() =>
        {
            percent = Math.Clamp(percent, 0, 100);
            ProgressPercentText.Text = $"{percent:0}%";
            ProgressDetailText.Text = detail;
            if (title != null) ProgressTitleText.Text = title;
            if (ProgressFill.Parent is FrameworkElement parent && parent.ActualWidth > 0)
                ProgressFill.Width = parent.ActualWidth * (percent / 100.0);
        });
    }

    private void SetStepState(int step, string state)
    {
        if (_silentMode) return;
        Dispatcher.Invoke(() =>
        {
            var (icon, text) = step switch
            {
                1 => (Step1Icon, Step1Text),
                2 => (Step2Icon, Step2Text),
                3 => (Step3Icon, Step3Text),
                _ => (Step4Icon, Step4Text)
            };
            if (state == "active")
            {
                icon.Text = "●";
                icon.Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(14, 165, 233));
                text.Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(15, 23, 42));
                text.FontWeight = FontWeights.SemiBold;
            }
            else if (state == "done")
            {
                icon.Text = "✓";
                icon.Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(16, 185, 129));
                text.Foreground = new SolidColorBrush(System.Windows.Media.Color.FromRgb(71, 85, 105));
                text.FontWeight = FontWeights.Normal;
            }
        });
    }

    private async Task<bool> RunInstallAsync(string targetDir, bool createDesktop, bool createStartMenu)
    {
        try
        {
            if (_manifest == null) throw new InvalidOperationException("未找到安装包清单。");

            SetStepState(1, "active");
            SetProgress(2, "正在校验目录与已安装版本清单...", "准备更新与目录校验");
            Directory.CreateDirectory(targetDir);

            string localManifestPath = Path.Combine(targetDir, LocalManifestName);
            InstalledManifest? localManifest = TryReadLocalManifest(localManifestPath);
            SetStepState(1, "done");

            SetStepState(2, "active");
            SetProgress(5, "正在比对文件并写入变更项...", _isPatchMode ? "正在应用增量更新" : "正在安装/增量升级程序");

            var appFiles = _manifest.Files.Where(f => f.Kind == "app").ToList();
            var blobMap = _manifest.Blobs.ToDictionary(b => b.Id);
            var extractedBlobPath = new Dictionary<int, string>();
            long appTotalBytes = Math.Max(1, appFiles.Sum(f => f.Size));
            long processedBytes = 0;
            int writtenCount = 0;
            int skippedCount = 0;

            await Task.Run(() =>
            {
                using var selfStream = new FileStream(_selfExePath, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024);
                byte[] copyBuf = new byte[256 * 1024];
                int count = 0;

                foreach (var file in appFiles)
                {
                    count++;
                    string destPath = Path.Combine(targetDir, file.Path.Replace('/', Path.DirectorySeparatorChar));

                    bool unchanged = !string.IsNullOrEmpty(file.Sha256) &&
                        localManifest != null &&
                        localManifest.Files.TryGetValue(file.Path, out var existingInfo) &&
                        existingInfo.Sha256.Equals(file.Sha256, StringComparison.OrdinalIgnoreCase) &&
                        File.Exists(destPath) &&
                        new FileInfo(destPath).Length == file.Size;

                    if (unchanged)
                    {
                        skippedCount++;
                    }
                    else
                    {
                        string? destParent = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(destParent)) Directory.CreateDirectory(destParent);

                        if (extractedBlobPath.TryGetValue(file.BlobId, out string? existingPath) && File.Exists(existingPath))
                        {
                            File.Copy(existingPath, destPath, overwrite: true);
                        }
                        else
                        {
                            var blob = blobMap[file.BlobId];
                            ExtractBlobToFile(selfStream, blob, destPath, copyBuf);
                            extractedBlobPath[file.BlobId] = destPath;
                        }
                        writtenCount++;
                    }

                    processedBytes += file.Size;
                    if (count % 15 == 0 || count == appFiles.Count)
                    {
                        double pct = 5.0 + (processedBytes * 73.0 / appTotalBytes);
                        SetProgress(pct, $"[{count}/{appFiles.Count}] 写入 {writtenCount} / 跳过 {skippedCount} · {file.Path}");
                    }
                }

                var toDelete = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                if (_manifest.DeletedFiles != null)
                {
                    foreach (var d in _manifest.DeletedFiles) toDelete.Add(d);
                }
                if (!_isPatchMode && localManifest != null)
                {
                    var newSet = new HashSet<string>(appFiles.Select(f => f.Path), StringComparer.OrdinalIgnoreCase);
                    foreach (var oldRel in localManifest.Files.Keys)
                    {
                        if (!newSet.Contains(oldRel)) toDelete.Add(oldRel);
                    }
                }

                foreach (var relDel in toDelete)
                {
                    string delFull = Path.Combine(targetDir, relDel.Replace('/', Path.DirectorySeparatorChar));
                    try { if (File.Exists(delFull)) File.Delete(delFull); } catch { }
                }

                var updatedFiles = localManifest != null
                    ? new Dictionary<string, InstalledFileInfo>(localManifest.Files, StringComparer.OrdinalIgnoreCase)
                    : new Dictionary<string, InstalledFileInfo>(StringComparer.OrdinalIgnoreCase);
                if (!_isPatchMode) updatedFiles.Clear();
                foreach (var d in toDelete) updatedFiles.Remove(d);
                foreach (var f in appFiles)
                    updatedFiles[f.Path] = new InstalledFileInfo(f.Sha256 ?? "", f.Size);

                var newLocalManifest = new InstalledManifest(_manifest.Version, DateTime.UtcNow.ToString("O"), updatedFiles);
                File.WriteAllText(localManifestPath, JsonSerializer.Serialize(newLocalManifest), new UTF8Encoding(false));
            });
            SetStepState(2, "done");

            SetStepState(3, "active");
            if (_isPatchMode)
            {
                SetProgress(92, "增量更新无需重复安装系统运行库");
            }
            else
            {
                SetProgress(80, "检测本机运行环境...", "正在配置运行环境");
                var redistFiles = _manifest.Files.Where(f => f.Kind == "redist").ToList();
                string tempRedistDir = Path.Combine(Path.GetTempPath(), "zerogis-setup-" + Guid.NewGuid().ToString("N")[..8]);
                try
                {
                    if (!_vcInstalled)
                    {
                        var vcRec = redistFiles.FirstOrDefault(f => f.Path.Contains("vc_redist", StringComparison.OrdinalIgnoreCase));
                        if (vcRec != null)
                        {
                            Directory.CreateDirectory(tempRedistDir);
                            SetProgress(83, "正在离线安装 Visual C++ 2015–2022 (x64)...");
                            string vcExe = Path.Combine(tempRedistDir, Path.GetFileName(vcRec.Path));
                            await ExtractSingleFileAsync(vcRec, blobMap[vcRec.BlobId], vcExe);
                            await RunInstallerProcessAsync(vcExe, "/install /quiet /norestart");
                        }
                    }

                    if (!_wv2Installed)
                    {
                        var wvRec = redistFiles.FirstOrDefault(f => f.Path.Contains("WebView2", StringComparison.OrdinalIgnoreCase));
                        if (wvRec != null)
                        {
                            Directory.CreateDirectory(tempRedistDir);
                            SetProgress(88, "正在离线安装 Edge WebView2 Runtime（约需 20–40 秒）...");
                            string wvExe = Path.Combine(tempRedistDir, Path.GetFileName(wvRec.Path));
                            await ExtractSingleFileAsync(wvRec, blobMap[wvRec.BlobId], wvExe);
                            await RunInstallerProcessAsync(wvExe, "/silent /install");
                        }
                    }
                }
                finally
                {
                    try { if (Directory.Exists(tempRedistDir)) Directory.Delete(tempRedistDir, true); } catch { }
                }
                SetProgress(94, "运行环境已就绪");
            }
            SetStepState(3, "done");

            SetStepState(4, "active");
            SetProgress(96, "正在更新快捷方式与卸载入口...", "即将完成");

            await Task.Run(() =>
            {
                string mainExe = Path.Combine(targetDir, "GeoWorkspaceStudio.exe");
                string uninstallVbs = WriteUninstaller(targetDir, _manifest.Version);
                string uninstallDisplayCmd = $"wscript.exe //nologo \"{uninstallVbs}\"";

                if (createDesktop)
                {
                    string publicDesktop = Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
                    string desktopDir = Directory.Exists(publicDesktop) ? publicDesktop : Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    CreateShortcut(Path.Combine(desktopDir, $"{AppName}.lnk"), mainExe, targetDir, "ZEROGIS 桌面空间工作站");
                }

                if (createStartMenu)
                {
                    string startRoot = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
                    if (!Directory.Exists(startRoot)) startRoot = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                    string startFolder = Path.Combine(startRoot, AppName);
                    Directory.CreateDirectory(startFolder);
                    CreateShortcut(Path.Combine(startFolder, $"{AppName}.lnk"), mainExe, targetDir, "ZEROGIS 桌面空间工作站");
                    CreateShortcut(Path.Combine(startFolder, $"卸载 {AppName}.lnk"), "wscript.exe", targetDir, "卸载 ZEROGIS", $"//nologo \"{uninstallVbs}\"", $"{mainExe},0");
                }

                int sizeKb = _isPatchMode ? 1500000 : (int)(_manifest.TotalRawBytes / 1024);
                RegisterUninstallEntry(targetDir, mainExe, uninstallDisplayCmd, _manifest.Version, sizeKb);
            });

            SetProgress(100, $"完成（写入 {writtenCount} 项，跳过未变更 {skippedCount} 项）");
            SetStepState(4, "done");
            return true;
        }
        catch (Exception ex)
        {
            if (!_silentMode)
            {
                Dispatcher.Invoke(() =>
                    System.Windows.MessageBox.Show($"安装/更新过程中发生错误：\n{ex.Message}", "操作失败", MessageBoxButton.OK, MessageBoxImage.Error));
            }
            return false;
        }
    }

    private static (string? InstallDir, string? Version) DetectExistingInstall()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(UninstallRegPath);
            if (key == null) return (null, null);
            string? loc = key.GetValue("InstallLocation") as string;
            string? ver = key.GetValue("DisplayVersion") as string;
            if (!string.IsNullOrWhiteSpace(loc) && Directory.Exists(loc))
                return (loc, ver);
        }
        catch { }
        return (null, null);
    }

    private static InstalledManifest? TryReadLocalManifest(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            return JsonSerializer.Deserialize<InstalledManifest>(File.ReadAllText(path));
        }
        catch { return null; }
    }

    private async Task ExtractSingleFileAsync(FileRecord rec, BlobRecord blob, string destPath)
    {
        await Task.Run(() =>
        {
            using var selfStream = new FileStream(_selfExePath, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024);
            ExtractBlobToFile(selfStream, blob, destPath, new byte[256 * 1024]);
        });
    }

    private static void ExtractBlobToFile(FileStream source, BlobRecord blob, string destPath, byte[] buffer)
    {
        source.Position = blob.Offset;
        using var slice = new BoundedReadStream(source, blob.CompressedSize);
        using var outFs = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None, 256 * 1024);

        if (blob.Method == 1)
        {
            using var ds = new DeflateStream(slice, CompressionMode.Decompress, leaveOpen: true);
            int read;
            while ((read = ds.Read(buffer, 0, buffer.Length)) > 0)
                outFs.Write(buffer, 0, read);
        }
        else
        {
            int read;
            while ((read = slice.Read(buffer, 0, buffer.Length)) > 0)
                outFs.Write(buffer, 0, read);
        }
    }

    private static async Task RunInstallerProcessAsync(string exePath, string arguments)
    {
        using var proc = Process.Start(new ProcessStartInfo
        {
            FileName = exePath,
            Arguments = arguments,
            UseShellExecute = false,
            CreateNoWindow = true
        });
        if (proc != null)
            await proc.WaitForExitAsync();
    }

    private static PackageManifest? TryReadManifest(string exePath)
    {
        try
        {
            if (!File.Exists(exePath)) return null;
            using var fs = new FileStream(exePath, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (fs.Length < 24) return null;
            fs.Position = fs.Length - 24;
            using var br = new BinaryReader(fs, Encoding.ASCII, leaveOpen: true);
            long payloadStart = br.ReadInt64();
            long manifestOffset = br.ReadInt64();
            int manifestLength = br.ReadInt32();
            string magic = Encoding.ASCII.GetString(br.ReadBytes(4));
            if (magic != "ZPKG" || manifestLength <= 0 || manifestOffset < payloadStart || manifestOffset + manifestLength > fs.Length - 24)
                return null;

            fs.Position = manifestOffset;
            byte[] jsonBytes = br.ReadBytes(manifestLength);
            return JsonSerializer.Deserialize<PackageManifest>(jsonBytes);
        }
        catch { return null; }
    }

    private static bool IsVcRedistInstalled()
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\VisualStudio\14.0\VC\Runtimes\x64");
            if (key == null) return false;
            var installed = key.GetValue("Installed");
            var major = key.GetValue("Major");
            return installed is int i && i == 1 && major is int m && m >= 14;
        }
        catch { return false; }
    }

    private static bool IsWebView2Installed()
    {
        string[] paths =
        [
            @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
        ];
        foreach (var root in new[] { Registry.LocalMachine, Registry.CurrentUser })
        {
            foreach (var p in paths)
            {
                try
                {
                    using var key = root.OpenSubKey(p);
                    var pv = key?.GetValue("pv") as string;
                    if (!string.IsNullOrWhiteSpace(pv) && pv != "0.0.0.0")
                        return true;
                }
                catch { }
            }
        }
        return false;
    }

    private static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description, string? arguments = null, string? iconLocation = null)
    {
        Type? shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return;
        dynamic? shell = Activator.CreateInstance(shellType);
        if (shell == null) return;
        dynamic shortcut = shell.CreateShortcut(shortcutPath);
        shortcut.TargetPath = targetPath;
        shortcut.WorkingDirectory = workingDir;
        shortcut.Description = description;
        if (!string.IsNullOrEmpty(arguments))
            shortcut.Arguments = arguments;
        if (!string.IsNullOrEmpty(iconLocation))
            shortcut.IconLocation = iconLocation;
        else if (targetPath.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            shortcut.IconLocation = $"{targetPath},0";
        shortcut.Save();
    }

    private static string WriteUninstaller(string targetDir, string version)
    {
        string psPath = Path.Combine(targetDir, "Uninstall-ZEROGIS.ps1");
        string vbsPath = Path.Combine(targetDir, "Uninstall-ZEROGIS.vbs");

        string escapedTarget = targetDir.Replace("'", "''");
        string escapedVer = version.Replace("'", "''");

        string psContent = $$"""
param(
    [string]$InstallDir = '{{escapedTarget}}',
    [string]$AppVersion = '{{escapedVer}}'
)

# 自动提权为管理员（确保可清理 Program Files 与 HKLM 注册表）
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    $argList = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File `"$PSCommandPath`" -InstallDir `"$InstallDir`" -AppVersion `"$AppVersion`""
    Start-Process powershell.exe -ArgumentList $argList -Verb RunAs
    exit 0
}

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase

[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="卸载 ZEROGIS"
        Width="520" Height="410"
        WindowStartupLocation="CenterScreen"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        ResizeMode="NoResize"
        FontFamily="Microsoft YaHei UI, Segoe UI">
    <Window.Resources>
        <Style x:Key="DangerBtn" TargetType="Button">
            <Setter Property="Background">
                <Setter.Value>
                    <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                        <GradientStop Color="#F43F5E" Offset="0"/>
                        <GradientStop Color="#E11D48" Offset="1"/>
                    </LinearGradientBrush>
                </Setter.Value>
            </Setter>
            <Setter Property="Foreground" Value="White"/>
            <Setter Property="FontSize" Value="14.5"/>
            <Setter Property="FontWeight" Value="SemiBold"/>
            <Setter Property="Height" Value="42"/>
            <Setter Property="Padding" Value="24,0"/>
            <Setter Property="BorderThickness" Value="0"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}" CornerRadius="10" Padding="{TemplateBinding Padding}">
                            <Border.Effect>
                                <DropShadowEffect Color="#E11D48" BlurRadius="14" ShadowDepth="3" Opacity="0.22"/>
                            </Border.Effect>
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.92"/>
                            </Trigger>
                            <Trigger Property="IsPressed" Value="True">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.82"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="PrimaryBtn" TargetType="Button">
            <Setter Property="Background">
                <Setter.Value>
                    <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                        <GradientStop Color="#0D9488" Offset="0"/>
                        <GradientStop Color="#0284C7" Offset="1"/>
                    </LinearGradientBrush>
                </Setter.Value>
            </Setter>
            <Setter Property="Foreground" Value="White"/>
            <Setter Property="FontSize" Value="14.5"/>
            <Setter Property="FontWeight" Value="SemiBold"/>
            <Setter Property="Height" Value="42"/>
            <Setter Property="Padding" Value="26,0"/>
            <Setter Property="BorderThickness" Value="0"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}" CornerRadius="10" Padding="{TemplateBinding Padding}">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.92"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="GhostBtn" TargetType="Button">
            <Setter Property="Background" Value="#F1F5F9"/>
            <Setter Property="Foreground" Value="#334155"/>
            <Setter Property="FontSize" Value="14"/>
            <Setter Property="FontWeight" Value="Medium"/>
            <Setter Property="Height" Value="42"/>
            <Setter Property="Padding" Value="22,0"/>
            <Setter Property="BorderThickness" Value="0"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}" CornerRadius="10" Padding="{TemplateBinding Padding}">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Background" Value="#E2E8F0"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="WinBtn" TargetType="Button">
            <Setter Property="Background" Value="Transparent"/>
            <Setter Property="Foreground" Value="#94A3B8"/>
            <Setter Property="Width" Value="30"/>
            <Setter Property="Height" Value="30"/>
            <Setter Property="FontSize" Value="12"/>
            <Setter Property="BorderThickness" Value="0"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}" CornerRadius="8">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Background" Value="#F1F5F9"/>
                                <Setter Property="Foreground" Value="#0F172A"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="ModernCheck" TargetType="CheckBox">
            <Setter Property="Foreground" Value="#475569"/>
            <Setter Property="FontSize" Value="12.5"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="CheckBox">
                        <StackPanel Orientation="Horizontal" VerticalAlignment="Center" Background="Transparent">
                            <Border x:Name="Box" Width="17" Height="17" CornerRadius="5" Background="White" BorderBrush="#CBD5E1" BorderThickness="1.5" VerticalAlignment="Center">
                                <Path x:Name="Mark" Data="M 3.5,8.5 L 6.8,11.8 L 12.5,4.8" Stroke="White" StrokeThickness="2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" Visibility="Collapsed"/>
                            </Border>
                            <ContentPresenter Margin="8,0,0,0" VerticalAlignment="Center"/>
                        </StackPanel>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsChecked" Value="True">
                                <Setter TargetName="Box" Property="Background" Value="#E11D48"/>
                                <Setter TargetName="Box" Property="BorderBrush" Value="#E11D48"/>
                                <Setter TargetName="Mark" Property="Visibility" Value="Visible"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>
    </Window.Resources>

    <Border Margin="18" CornerRadius="18" Background="White" BorderBrush="#E2E8F0" BorderThickness="1">
        <Border.Effect>
            <DropShadowEffect Color="#0F172A" BlurRadius="26" ShadowDepth="8" Opacity="0.16"/>
        </Border.Effect>
        <Grid>
            <Grid.RowDefinitions>
                <RowDefinition Height="Auto"/>
                <RowDefinition Height="*"/>
            </Grid.RowDefinitions>

            <!-- 顶部柔和暖白头部 -->
            <Border x:Name="TitleBar" Grid.Row="0" CornerRadius="17,17,0,0" Padding="24,14,14,16">
                <Border.Background>
                    <LinearGradientBrush StartPoint="0,0" EndPoint="1,1">
                        <GradientStop Color="#FFF1F2" Offset="0"/>
                        <GradientStop Color="#F8FAFC" Offset="0.6"/>
                        <GradientStop Color="#FFFFFF" Offset="1"/>
                    </LinearGradientBrush>
                </Border.Background>
                <Grid>
                    <Button x:Name="BtnClose" Content="✕" Style="{StaticResource WinBtn}" HorizontalAlignment="Right" VerticalAlignment="Top"/>
                    <StackPanel HorizontalAlignment="Center" Margin="0,8,10,0">
                        <Border Width="54" Height="54" CornerRadius="15" Background="#FFE4E6" HorizontalAlignment="Center">
                            <TextBlock Text="Z" Foreground="#E11D48" FontSize="26" FontWeight="Bold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <StackPanel Orientation="Horizontal" HorizontalAlignment="Center" Margin="0,11,0,0">
                            <TextBlock Text="卸载 ZEROGIS" Foreground="#0F172A" FontSize="20" FontWeight="Bold" VerticalAlignment="Center"/>
                            <Border Background="#F1F5F9" CornerRadius="6" Padding="7,2" Margin="8,0,0,0" VerticalAlignment="Center">
                                <TextBlock x:Name="VerText" Text="v3.6.3" Foreground="#475569" FontSize="11.5" FontWeight="SemiBold"/>
                            </Border>
                        </StackPanel>
                        <TextBlock x:Name="SubText" Text="将移除本机程序文件与桌面快捷方式" Foreground="#64748B" FontSize="12.5" HorizontalAlignment="Center" Margin="0,5,0,0"/>
                    </StackPanel>
                </Grid>
            </Border>

            <!-- 页面 1: 确认卸载 -->
            <Grid x:Name="PageConfirm" Grid.Row="1" Margin="32,4,32,24" Visibility="Visible">
                <Grid.RowDefinitions>
                    <RowDefinition Height="Auto"/>
                    <RowDefinition Height="Auto"/>
                    <RowDefinition Height="*"/>
                    <RowDefinition Height="Auto"/>
                </Grid.RowDefinitions>

                <Border Grid.Row="0" Background="#F8FAFC" BorderBrush="#E2E8F0" BorderThickness="1" CornerRadius="10" Padding="14,11">
                    <StackPanel>
                        <TextBlock Text="当前安装位置" Foreground="#64748B" FontSize="11.5"/>
                        <TextBlock x:Name="PathText" Text="" Foreground="#0F172A" FontSize="12.5" FontWeight="Medium" TextTrimming="CharacterEllipsis" Margin="0,4,0,0"/>
                    </StackPanel>
                </Border>

                <CheckBox x:Name="ChkRemoveData" Grid.Row="1" Content="同时删除个人工作区与日志数据（默认保留）" IsChecked="False" Style="{StaticResource ModernCheck}" Margin="2,16,0,0"/>

                <Grid Grid.Row="3">
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width="*"/>
                        <ColumnDefinition Width="12"/>
                        <ColumnDefinition Width="1.4*"/>
                    </Grid.ColumnDefinitions>
                    <Button x:Name="BtnCancel" Grid.Column="0" Content="取消" Style="{StaticResource GhostBtn}"/>
                    <Button x:Name="BtnUninstall" Grid.Column="2" Content="确认卸载" Style="{StaticResource DangerBtn}"/>
                </Grid>
            </Grid>

            <!-- 页面 2: 正在卸载 -->
            <Grid x:Name="PageProgress" Grid.Row="1" Margin="34,10,34,26" Visibility="Collapsed">
                <StackPanel VerticalAlignment="Center">
                    <Grid Margin="0,0,0,10">
                        <TextBlock x:Name="ProgTitle" Text="正在卸载 ZEROGIS..." Foreground="#0F172A" FontSize="15" FontWeight="SemiBold" VerticalAlignment="Bottom"/>
                        <TextBlock x:Name="ProgPct" Text="0%" Foreground="#E11D48" FontSize="21" FontWeight="Bold" HorizontalAlignment="Right"/>
                    </Grid>
                    <Border x:Name="ProgTrack" Height="8" CornerRadius="4" Background="#E2E8F0" ClipToBounds="True">
                        <Border x:Name="ProgFill" HorizontalAlignment="Left" Width="0" CornerRadius="4">
                            <Border.Background>
                                <LinearGradientBrush StartPoint="0,0" EndPoint="1,0">
                                    <GradientStop Color="#F43F5E" Offset="0"/>
                                    <GradientStop Color="#E11D48" Offset="1"/>
                                </LinearGradientBrush>
                            </Border.Background>
                        </Border>
                    </Border>
                    <TextBlock x:Name="ProgDetail" Text="正在停止运行中的进程..." Foreground="#64748B" FontSize="12" Margin="0,10,0,0" TextTrimming="CharacterEllipsis"/>
                </StackPanel>
            </Grid>

            <!-- 页面 3: 卸载完成 -->
            <Grid x:Name="PageDone" Grid.Row="1" Margin="32,4,32,24" Visibility="Collapsed">
                <Grid.RowDefinitions>
                    <RowDefinition Height="*"/>
                    <RowDefinition Height="Auto"/>
                </Grid.RowDefinitions>
                <StackPanel Grid.Row="0" VerticalAlignment="Center" HorizontalAlignment="Center">
                    <Border Width="50" Height="50" CornerRadius="25" Background="#DCFCE7" HorizontalAlignment="Center">
                        <TextBlock Text="✓" Foreground="#10B981" FontSize="24" FontWeight="Bold" HorizontalAlignment="Center" VerticalAlignment="Center"/>
                    </Border>
                    <TextBlock Text="卸载完成" Foreground="#0F172A" FontSize="19" FontWeight="Bold" HorizontalAlignment="Center" Margin="0,12,0,0"/>
                    <TextBlock x:Name="DoneHint" Text="ZEROGIS 已从您的电脑中移除" Foreground="#64748B" FontSize="12.5" HorizontalAlignment="Center" Margin="0,6,0,0"/>
                </StackPanel>
                <Button x:Name="BtnDone" Grid.Row="1" Content="完成" Style="{StaticResource PrimaryBtn}"/>
            </Grid>
        </Grid>
    </Border>
</Window>
"@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$win = [Windows.Markup.XamlReader]::Load($reader)

$titleBar     = $win.FindName('TitleBar')
$btnClose     = $win.FindName('BtnClose')
$verText      = $win.FindName('VerText')
$subText      = $win.FindName('SubText')
$pathText     = $win.FindName('PathText')
$chkRemove    = $win.FindName('ChkRemoveData')
$pageConfirm  = $win.FindName('PageConfirm')
$pageProgress = $win.FindName('PageProgress')
$pageDone     = $win.FindName('PageDone')
$btnCancel    = $win.FindName('BtnCancel')
$btnUninstall = $win.FindName('BtnUninstall')
$progTitle    = $win.FindName('ProgTitle')
$progPct      = $win.FindName('ProgPct')
$progTrack    = $win.FindName('ProgTrack')
$progFill     = $win.FindName('ProgFill')
$progDetail   = $win.FindName('ProgDetail')
$doneHint     = $win.FindName('DoneHint')
$btnDone      = $win.FindName('BtnDone')

$verText.Text = "v$AppVersion"
$pathText.Text = $InstallDir

$titleBar.Add_MouseLeftButtonDown({ $win.DragMove() })
$btnClose.Add_Click({ $win.Close() })
$btnCancel.Add_Click({ $win.Close() })
$btnDone.Add_Click({ $win.Close() })

function Set-Prog([int]$pct, [string]$detail) {
    $progPct.Text = "$pct%"
    $progDetail.Text = $detail
    if ($progTrack.ActualWidth -gt 0) {
        $progFill.Width = $progTrack.ActualWidth * ($pct / 100.0)
    }
    [System.Windows.Threading.Dispatcher]::CurrentDispatcher.Invoke([Action]{}, [System.Windows.Threading.DispatcherPriority]::Render)
}

$btnUninstall.Add_Click({
    $removeData = ($chkRemove.IsChecked -eq $true)
    $pageConfirm.Visibility = 'Collapsed'
    $pageProgress.Visibility = 'Visible'
    $btnClose.IsEnabled = $false
    $subText.Text = '正在清理程序文件，请稍候...'

    Set-Prog 10 '正在关闭运行中的 ZEROGIS 进程...'
    Get-Process -Name 'GeoWorkspaceStudio' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 350

    Set-Prog 28 '正在移除桌面与开始菜单快捷方式...'
    $desk1 = Join-Path ([Environment]::GetFolderPath('CommonDesktopDirectory')) 'ZEROGIS.lnk'
    $desk2 = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'ZEROGIS.lnk'
    Remove-Item -LiteralPath $desk1,$desk2 -Force -ErrorAction SilentlyContinue
    $start1 = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'ZEROGIS'
    $start2 = Join-Path ([Environment]::GetFolderPath('Programs')) 'ZEROGIS'
    Remove-Item -LiteralPath $start1,$start2 -Recurse -Force -ErrorAction SilentlyContinue

    Set-Prog 45 '正在清理系统卸载注册表项...'
    Remove-Item -Path 'HKLM:\{{UninstallRegPath}}' -Force -ErrorAction SilentlyContinue

    Set-Prog 60 '正在移除程序核心文件...'
    if (Test-Path -LiteralPath $InstallDir) {
        if ($removeData) {
            Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue | ForEach-Object {
                Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
            }
            Remove-Item -LiteralPath $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
            $doneHint.Text = 'ZEROGIS 及全部数据已彻底移除'
        } else {
            $keepDirs = @('workspace', 'logs', 'edit-workspaces', 'output')
            $items = Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
            $total = [Math]::Max(1, $items.Count)
            $idx = 0
            foreach ($it in $items) {
                $idx++
                if ($it.PSIsContainer -and ($keepDirs -contains $it.Name.ToLowerInvariant())) { continue }
                Remove-Item -LiteralPath $it.FullName -Recurse -Force -ErrorAction SilentlyContinue
                $p = 60 + [int](36 * $idx / $total)
                if ($idx % 12 -eq 0 -or $idx -eq $total) { Set-Prog $p "正在清理 $($it.Name)..." }
            }
            $rem = Get-ChildItem -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
            if (-not $rem) {
                Remove-Item -LiteralPath $InstallDir -Force -ErrorAction SilentlyContinue
                $doneHint.Text = 'ZEROGIS 已从您的电脑中完全移除'
            } else {
                $doneHint.Text = '程序已移除（您的个人工作区与日志已保留）'
            }
        }
    }

    Set-Prog 100 '卸载完成'
    $pageProgress.Visibility = 'Collapsed'
    $pageDone.Visibility = 'Visible'
    $btnClose.IsEnabled = $true
    $subText.Text = '感谢使用 ZEROGIS'
})

$null = $win.ShowDialog()
""";

        string vbsContent = $$""""
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
srcPs = fso.GetParentFolderName(WScript.ScriptFullName) & "\Uninstall-ZEROGIS.ps1"
tmpPs = sh.ExpandEnvironmentStrings("%TEMP%") & "\zerogis-uninstall-" & Int(Timer * 100) & ".ps1"
If fso.FileExists(srcPs) Then
    fso.CopyFile srcPs, tmpPs, True
    cmd = "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -STA -File """ & tmpPs & """ -InstallDir """ & fso.GetParentFolderName(WScript.ScriptFullName) & """ -AppVersion ""{{version}}"""
    sh.Run cmd, 0, False
End If
"""";

        File.WriteAllText(psPath, psContent, new UTF8Encoding(true));
        File.WriteAllText(vbsPath, vbsContent, Encoding.Default);
        return vbsPath;
    }

    private static void RegisterUninstallEntry(string installDir, string mainExe, string uninstallCmd, string version, int sizeKb)
    {
        using var key = Registry.LocalMachine.CreateSubKey(UninstallRegPath);
        key.SetValue("DisplayName", "ZEROGIS 桌面空间工作站");
        key.SetValue("DisplayVersion", version);
        key.SetValue("Publisher", "ZEROGIS");
        key.SetValue("InstallLocation", installDir);
        key.SetValue("DisplayIcon", $"{mainExe},0");
        key.SetValue("UninstallString", uninstallCmd);
        key.SetValue("EstimatedSize", sizeKb, RegistryValueKind.DWord);
        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
    }
}

internal sealed class BoundedReadStream : Stream
{
    private readonly Stream _inner;
    private readonly long _length;
    private long _remaining;

    public BoundedReadStream(Stream inner, long length)
    {
        _inner = inner;
        _length = length;
        _remaining = length;
    }

    public override bool CanRead => true;
    public override bool CanSeek => false;
    public override bool CanWrite => false;
    public override long Length => _length;
    public override long Position { get => _length - _remaining; set => throw new NotSupportedException(); }
    public override void Flush() { }
    public override int Read(byte[] buffer, int offset, int count)
    {
        if (_remaining <= 0) return 0;
        int toRead = (int)Math.Min(count, _remaining);
        int read = _inner.Read(buffer, offset, toRead);
        _remaining -= read;
        return read;
    }
    public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
    public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
}

public record BlobRecord(int Id, long Offset, long CompressedSize, long RawSize, int Method);
public record FileRecord(string Path, string Kind, int BlobId, long Size, string? Sha256 = null);
public record PackageManifest(
    string Version,
    string AppName,
    string PackageKind,
    string BaseVersion,
    long TotalRawBytes,
    long UniqueRawBytes,
    List<BlobRecord> Blobs,
    List<FileRecord> Files,
    List<string> DeletedFiles);
public record InstalledFileInfo(string Sha256, long Size);
public record InstalledManifest(string Version, string UpdatedAtUtc, Dictionary<string, InstalledFileInfo> Files);
