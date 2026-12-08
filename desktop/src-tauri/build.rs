fn main() {
    // Команды доступны только окну настроек (capabilities/settings.json), но не
    // странице сервера в главном окне.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&["get_state", "save_settings", "check_now", "install_update"]),
    ))
    .expect("tauri build");
}
