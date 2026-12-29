// Без консольного окна в Windows для релизной сборки.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hr_assistant_desktop_lib::run();
}
