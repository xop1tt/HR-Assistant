// Сборка Caddy для образа веб-сервера (frontend/Dockerfile, цель prod).
//
// Свой бинарный файл вместо официального образа caddy: исправления в зависимостях Caddy и в Go
// выходят раньше, чем новый выпуск образа. Состав модулей — стандартный, как в официальной сборке.
// Версии Caddy и зависимостей — в go.mod; их обновляет Dependabot (экосистема gomod).
// smallstep/certificates и go.step.sm/crypto новее, чем в самом Caddy 2.11.9: старые версии тянут
// go-jose v3, в которой уязвимости не исправлены.
package main

import (
	caddycmd "github.com/caddyserver/caddy/v2/cmd"

	_ "github.com/caddyserver/caddy/v2/modules/standard"
)

func main() {
	caddycmd.Main()
}
