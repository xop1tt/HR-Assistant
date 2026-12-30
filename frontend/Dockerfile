# Две цели: dev — сервер Vite с горячей перезагрузкой (docker-compose.yml),
# prod — собранная статика в Caddy с HTTPS и прокси /api (deploy/docker-compose.prod.yml).
# Базовые образы закреплены по digest (тег оставлен для читаемости); обновляет их Dependabot.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM deps AS dev
COPY . .
# Vite хранит кэш в node_modules, поэтому каталог принадлежит пользователю node; от root сервер не работает.
RUN chown node:node node_modules
USER node
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0", "--port", "5173"]

FROM deps AS build
COPY . .
RUN npm run build

# Caddy собирается из исходников (frontend/caddy): исправления в Go и в библиотеках Caddy выходят
# раньше, чем новый официальный образ, а сканер образов (Trivy) находит их в бинарном файле caddy.
FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS caddy
WORKDIR /src
COPY caddy/go.mod caddy/go.sum ./
RUN go mod download && go mod verify
COPY caddy/main.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /out/caddy .

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS prod
# Исправления безопасности для пакетов Alpine выходят чаще, чем образ caddy.
RUN apk upgrade --no-cache \
 && adduser -D -H -u 10001 web \
 && mkdir -p /data /config \
 && chown -R web:web /data /config
# Официальный образ даёт пользователя, каталоги и настройки по умолчанию; бинарный файл — свой.
COPY --from=caddy /out/caddy /usr/bin/caddy
COPY --from=build /app/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
# Не root: порты 80 и 443 внутри контейнера разрешает sysctl в docker-compose.prod.yml, а тома серверов,
# установленных раньше (файлы в них принадлежат root), передаёт этому пользователю сервис web-volumes там же.
USER web
