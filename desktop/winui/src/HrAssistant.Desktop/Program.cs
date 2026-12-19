using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.Windows.AppLifecycle;

namespace HrAssistant.Desktop;

/// <summary>
/// Точка входа. Копия программы может быть только одна: повторный запуск (ярлык, меню «Пуск») не открывает
/// вторую, а передаёт управление первой — та разворачивает и выводит вперёд своё окно — и сразу закрывается,
/// ничего не запуская (ни окна, ни движка).
/// </summary>
public static class Program
{
    private const string InstanceKey = "dev.xop1tt.hr-assistant";
    private static AppInstance? _main;

    /// <summary>Повторный запуск программы: показать окно (вызывается не в потоке окна).</summary>
    public static event Action? Reactivated;

    [STAThread]
    public static int Main()
    {
        WinRT.ComWrappersSupport.InitializeComWrappers();
        if (RedirectToRunningCopy()) return 0;
        Application.Start(p =>
        {
            var context = new DispatcherQueueSynchronizationContext(DispatcherQueue.GetForCurrentThread());
            SynchronizationContext.SetSynchronizationContext(context);
            _ = new App();
        });
        return 0;
    }

    private static bool RedirectToRunningCopy()
    {
        var key = AppInstance.FindOrRegisterForKey(InstanceKey);
        if (key.IsCurrent)
        {
            _main = key;
            key.Activated += (_, _) => Reactivated?.Invoke();
            return false;
        }
        // Разрешить первой копии вывести окно вперёд (иначе Windows только мигнёт кнопкой на панели задач).
        Native.AllowSetForegroundWindow(key.ProcessId);
        var args = AppInstance.GetCurrent().GetActivatedEventArgs();
        // Ждать переадресацию, не блокируя поток STA (так советует документация Windows App SDK).
        var done = Native.CreateEventW(0, true, false, null);
        _ = Task.Run(() =>
        {
            try { key.RedirectActivationToAsync(args).AsTask().Wait(TimeSpan.FromSeconds(10)); }
            catch (AggregateException) { }
            Native.SetEvent(done);
        });
        Native.CoWaitForMultipleObjects(0, 0xFFFFFFFF, 1, [done], out _);
        Native.CloseHandle(done);
        return true;
    }

    /// <summary>
    /// Освободить «одну копию» перед запуском установщика обновления: иначе запущенная им новая версия
    /// приняла бы эту, ещё не закрывшуюся, за работающую и сразу вышла.
    /// </summary>
    public static void ReleaseSingleInstance()
    {
        try { _main?.UnregisterKey(); } catch (System.Runtime.InteropServices.COMException) { }
        _main = null;
    }
}
