using System;
using System.Threading.Tasks;
using System.Windows;

namespace GeoWorkspaceStudio;

public partial class App : Application
{
    protected override void OnStartup(StartupEventArgs e)
    {
        // Exception observation only. All records go to DesktopDiagnostics -> Python center.
        DispatcherUnhandledException += (_, args) =>
            DesktopDiagnostics.Report("CRITICAL", "WPF_DISPATCHER_EXCEPTION", args.Exception.Message);
        AppDomain.CurrentDomain.UnhandledException += (_, args) =>
            DesktopDiagnostics.Report("CRITICAL", "DOTNET_UNHANDLED_EXCEPTION",
                (args.ExceptionObject as Exception)?.Message ?? "Unknown .NET exception");
        TaskScheduler.UnobservedTaskException += (_, args) =>
            DesktopDiagnostics.Report("ERROR", "DOTNET_TASK_EXCEPTION", args.Exception.Message);
        SessionEnding += (_, _) =>
        {
            if (MainWindow is MainWindow main)
                main.ShutdownFromSessionEnding();
        };
        Exit += (_, _) =>
        {
            if (MainWindow is MainWindow main)
                main.ShutdownFromSessionEnding();
        };
        base.OnStartup(e);
    }
}
