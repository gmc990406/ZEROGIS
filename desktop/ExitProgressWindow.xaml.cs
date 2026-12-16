using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Windows;
using System.Windows.Media;
using System.Windows.Threading;

namespace GeoWorkspaceStudio;

public partial class ExitProgressWindow : Window
{
    private readonly Stopwatch _stopwatch = new();
    private readonly DispatcherTimer _elapsedTimer;
    private int _totalSteps = 4;
    private bool _allowClose;

    public ExitProgressWindow(bool isDarkTheme)
    {
        InitializeComponent();
        ApplyTheme(isDarkTheme);
        _elapsedTimer = new DispatcherTimer(DispatcherPriority.Render)
        {
            Interval = TimeSpan.FromMilliseconds(50)
        };
        _elapsedTimer.Tick += (_, _) => UpdateElapsedText();
        Closing += OnWindowClosing;
    }

    public void Begin(int totalSteps)
    {
        _totalSteps = Math.Max(1, totalSteps);
        StageProgressBar.Minimum = 0;
        StageProgressBar.Maximum = _totalSteps;
        StageProgressBar.Value = 0;
        StepText.Text = $"01 / {_totalSteps:00}";
        SummaryText.Text = $"本次退出共 {_totalSteps} 个释放阶段，当前已完成 0 个";
        _stopwatch.Restart();
        UpdateElapsedText();
        _elapsedTimer.Start();
    }

    public void UpdateStage(int stepIndex, int completedSteps, string title, string detail)
    {
        var clampedStep = Math.Clamp(stepIndex, 1, _totalSteps);
        var clampedDone = Math.Clamp(completedSteps, 0, _totalSteps);
        StageTitleText.Text = title;
        StageDetailText.Text = detail;
        StepText.Text = $"{clampedStep:00} / {_totalSteps:00}";
        StageProgressBar.Value = clampedDone;
        SummaryText.Text = $"本次退出共 {_totalSteps} 个释放阶段，当前已完成 {clampedDone} 个";
        UpdateElapsedText();
    }

    public void Finish(bool success)
    {
        _elapsedTimer.Stop();
        _stopwatch.Stop();
        UpdateElapsedText();
        StageProgressBar.Value = _totalSteps;
        StepText.Text = $"{_totalSteps:00} / {_totalSteps:00}";
        StageTitleText.Text = success ? "资源已安全释放" : "已完成退出清理";
        StageDetailText.Text = success
            ? "后端服务、原生 GIS 进程与诊断日志已完整落盘"
            : "部分子进程已通过超时保护回收，正在结束工作站";
        SummaryText.Text = $"本次退出共 {_totalSteps} 个释放阶段，当前已完成 {_totalSteps} 个";
        StatusTagText.Text = "退出完成";
    }

    public void AllowClose()
    {
        _allowClose = true;
        _elapsedTimer.Stop();
    }

    private void OnWindowClosing(object? sender, CancelEventArgs e)
    {
        if (!_allowClose)
        {
            e.Cancel = true;
        }
    }

    private void UpdateElapsedText()
    {
        var elapsed = _stopwatch.Elapsed;
        ElapsedText.Text = $"{(int)elapsed.TotalMinutes:00}:{elapsed.Seconds:00}.{elapsed.Milliseconds / 100}";
    }

    private void ApplyTheme(bool isDark)
    {
        if (!isDark) return;
        CardBorder.Background = new SolidColorBrush(Color.FromRgb(14, 31, 51));
        CardBorder.BorderBrush = new SolidColorBrush(Color.FromRgb(31, 57, 84));
        TitleText.Foreground = new SolidColorBrush(Color.FromRgb(236, 246, 255));
        SubtitleText.Foreground = new SolidColorBrush(Color.FromRgb(148, 174, 197));
        ElapsedBadge.Background = new SolidColorBrush(Color.FromRgb(19, 39, 62));
        ElapsedBadge.BorderBrush = new SolidColorBrush(Color.FromRgb(35, 64, 94));
        ElapsedText.Foreground = new SolidColorBrush(Color.FromRgb(176, 206, 232));
        StagePanel.Background = new SolidColorBrush(Color.FromRgb(19, 39, 62));
        StagePanel.BorderBrush = new SolidColorBrush(Color.FromRgb(31, 58, 86));
        StageTitleText.Foreground = new SolidColorBrush(Color.FromRgb(236, 246, 255));
        StageDetailText.Foreground = new SolidColorBrush(Color.FromRgb(156, 182, 204));
        StepBadge.Background = new SolidColorBrush(Color.FromRgb(17, 50, 62));
        StepText.Foreground = new SolidColorBrush(Color.FromRgb(94, 234, 212));
        StageProgressBar.Background = new SolidColorBrush(Color.FromRgb(28, 52, 77));
        SummaryText.Foreground = new SolidColorBrush(Color.FromRgb(139, 167, 191));
        var accent = new SolidColorBrush(Color.FromRgb(45, 212, 191));
        StatusDot.Fill = accent;
        StatusTagText.Foreground = accent;
    }
}