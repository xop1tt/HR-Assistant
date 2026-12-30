fn main() {
    // Команды доступны только локальным страницам программы: окну настроек
    // (capabilities/settings.json) и стартовой странице главного окна (capabilities/start.json),
    // но не интерфейсу движка или сервера, который открывается в главном окне потом.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_state",
            "save_settings",
            "check_now",
            "install_update",
            "retry_open",
            "use_local",
            "open_log_folder",
            "skip_update",
            "window_control",
        ]),
    ))
    .expect("tauri build");
}
