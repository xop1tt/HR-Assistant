using System.Runtime.InteropServices;
using static HrAssistant.Desktop.Native;

namespace HrAssistant.Desktop;

/// <summary>
/// Значок в области уведомлений: щелчок открывает окно, в меню — «Открыть», «Настройки…», «Выход».
/// Своё скрытое окно Win32 принимает сообщения значка; после перезапуска Проводника значок добавляется снова.
/// </summary>
internal sealed class Tray : IDisposable
{
    private const uint CallbackMsg = WM_USER + 1;
    private const int CmdOpen = 1, CmdSettings = 2, CmdQuit = 3;

    private readonly WndProc _proc; // держим делегат, пока живо окно
    private readonly nint _hwnd;
    private readonly nint _icon;
    private readonly uint _taskbarCreated;
    private readonly string _tooltip;
    private bool _settingsEnabled;
    private bool _added;

    public event Action? Open;
    public event Action? Settings;
    public event Action? Quit;

    public Tray(string iconPath, string tooltip)
    {
        _tooltip = tooltip;
        _proc = WindowProc;
        var cls = "HrAssistantTray";
        var wc = new WNDCLASSEXW
        {
            cbSize = (uint)Marshal.SizeOf<WNDCLASSEXW>(),
            lpfnWndProc = Marshal.GetFunctionPointerForDelegate(_proc),
            hInstance = GetModuleHandleW(null),
            lpszClassName = cls,
        };
        RegisterClassExW(ref wc);
        // Обычное (невидимое) окно, а не окно только для сообщений: ему приходит TaskbarCreated.
        _hwnd = CreateWindowExW(0, cls, "HR Assistant tray", 0, 0, 0, 0, 0, 0, 0, wc.hInstance, 0);
        _taskbarCreated = RegisterWindowMessageW("TaskbarCreated");
        _icon = LoadImageW(0, iconPath, IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), LR_LOADFROMFILE);
        Add();
    }

    public bool SettingsEnabled
    {
        get => _settingsEnabled;
        set => _settingsEnabled = value;
    }

    private NOTIFYICONDATAW Data() => new()
    {
        cbSize = (uint)Marshal.SizeOf<NOTIFYICONDATAW>(),
        hWnd = _hwnd,
        uID = 1,
        uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP,
        uCallbackMessage = CallbackMsg,
        hIcon = _icon,
        szTip = _tooltip,
        szInfo = "",
        szInfoTitle = "",
    };

    private void Add()
    {
        var d = Data();
        _added = Shell_NotifyIconW(NIM_ADD, ref d);
    }

    private nint WindowProc(nint hWnd, uint msg, nint wParam, nint lParam)
    {
        if (msg == CallbackMsg)
        {
            switch ((int)lParam)
            {
                case WM_LBUTTONUP:
                case WM_LBUTTONDBLCLK:
                    Open?.Invoke();
                    break;
                case WM_RBUTTONUP:
                case WM_CONTEXTMENU:
                    ShowMenu();
                    break;
            }
            return 0;
        }
        if (msg == _taskbarCreated && _taskbarCreated != 0)
        {
            Add(); // Проводник перезапустился: значок пропал
            return 0;
        }
        return DefWindowProcW(hWnd, msg, wParam, lParam);
    }

    private void ShowMenu()
    {
        var menu = CreatePopupMenu();
        AppendMenuW(menu, MF_STRING, CmdOpen, "Открыть HR Assistant");
        AppendMenuW(menu, MF_STRING | (_settingsEnabled ? 0 : MF_GRAYED), CmdSettings, "Настройки…");
        AppendMenuW(menu, MF_SEPARATOR, 0, null);
        AppendMenuW(menu, MF_STRING, CmdQuit, "Выход");
        GetCursorPos(out var p);
        // Без вывода своего окна вперёд меню не закроется щелчком мимо него.
        SetForegroundWindow(_hwnd);
        var cmd = TrackPopupMenuEx(menu, TPM_RIGHTBUTTON | TPM_RETURNCMD | TPM_NONOTIFY, p.X, p.Y, _hwnd, 0);
        PostMessageW(_hwnd, WM_NULL, 0, 0);
        DestroyMenu(menu);
        switch (cmd)
        {
            case CmdOpen: Open?.Invoke(); break;
            case CmdSettings: Settings?.Invoke(); break;
            case CmdQuit: Quit?.Invoke(); break;
        }
    }

    public void Dispose()
    {
        if (_added)
        {
            var d = Data();
            Shell_NotifyIconW(NIM_DELETE, ref d);
            _added = false;
        }
        if (_icon != 0) DestroyIcon(_icon);
        DestroyWindow(_hwnd);
    }
}
