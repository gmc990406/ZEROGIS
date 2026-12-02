using System;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Threading;

namespace GeoWorkspaceStudio;

/// <summary>
/// Only WPF adapter for the Python-owned global diagnostic center.
/// DispatcherTimer ticks are proof that the WPF UI actually processed a callback.
/// There is NO independent local WPF log file or monitoring registry.
/// </summary>
internal sealed class DesktopDiagnostics : IDisposable
{
    private static DesktopDiagnostics? _current;
    private static readonly object RegistrationLock = new();
    private readonly DispatcherTimer _timer;
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(2) };
    private readonly string _address;
    private readonly string _key;
    private int _inFlight;
    private bool _disposed;

    private DesktopDiagnostics(Dispatcher dispatcher, string address, string key)
    {
        _address = address;
        _key = key;
        _timer = new DispatcherTimer(DispatcherPriority.Background, dispatcher)
        {
            Interval = TimeSpan.FromMilliseconds(750)
        };
        _timer.Tick += OnUiTick;
        dispatcher.BeginInvoke(new Action(() =>
        {
            if (!_disposed)
            {
                OnUiTick(null, EventArgs.Empty);
                _timer.Start();
            }
        }), DispatcherPriority.Background);
    }

    public static void Start(Dispatcher dispatcher, string address, string key)
    {
        lock (RegistrationLock)
        {
            if (_current is not null)
                throw new InvalidOperationException("全局桌面监测器已注册，不允许重复注册。");
            _current = new DesktopDiagnostics(dispatcher, address, key);
        }
    }

    public static void Report(string level, string code, string message)
    {
        _current?.Send("event", new { level, code, message = message.Length > 640 ? message[..640] : message });
    }

    private void OnUiTick(object? sender, EventArgs e)
    {
        if (_disposed || Interlocked.CompareExchange(ref _inFlight, 1, 0) != 0) return;
        // Do not await on dispatcher: the next heartbeat requires another UI tick.
        _ = SendHeartbeatAsync();
    }

    private async Task SendHeartbeatAsync()
    {
        try { await SendAsync("heartbeat", new { }); }
        finally { Interlocked.Exchange(ref _inFlight, 0); }
    }

    private void Send(string endpoint, object payload)
    {
        if (_disposed) return;
        _ = SendAsync(endpoint, payload);
    }

    private async Task SendAsync(string endpoint, object payload)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post,
                _address + "/api/diagnostics/desktop/" + endpoint);
            request.Headers.TryAddWithoutValidation("X-GeoWorkspace-Diagnostic-Key", _key);
            request.Content = new StringContent(JsonSerializer.Serialize(payload), Encoding.UTF8, "application/json");
            using var result = await _http.SendAsync(request).ConfigureAwait(false);
        }
        catch (HttpRequestException) { /* Server may be starting or shutting down. */ }
        catch (TaskCanceledException) { /* Server unavailable; never block the UI. */ }
        catch (ObjectDisposedException) { }
    }

    public static void Stop()
    {
        var instance = Interlocked.Exchange(ref _current, null);
        instance?.Dispose();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _timer.Stop();
        _http.Dispose();
    }
}

