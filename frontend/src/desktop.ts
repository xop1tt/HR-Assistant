// Интерфейс внутри настольной программы. Программа помечает своё окно до загрузки страницы
// (initialization script), а команды получает только через переход на служебный адрес:
// у страницы нет доступа к командам программы.
declare global {
  interface Window { __HRA_DESKTOP__?: boolean }
}

export const isDesktop = () => window.__HRA_DESKTOP__ === true

export function openDesktopSettings() {
  // Программа перехватывает этот переход и открывает окно своих настроек; страница остаётся на месте.
  window.location.assign('/__desktop/settings')
}
