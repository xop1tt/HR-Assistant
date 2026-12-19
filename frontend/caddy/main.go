// Сборка Caddy для образа веб-сервера (frontend/Dockerfile, цель prod).
//
// Свой бинарный файл вместо официального образа caddy: исправления в зависимостях Caddy и в Go
// выходят раньше, чем новый выпуск образа. Состав модулей — стандартный, как в официальной сборке.
// Версии Caddy и зависимостей — в go.mod; их обновляет Dependabot (экосистема gomod).
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() {
	caddycmd.Main()
}
