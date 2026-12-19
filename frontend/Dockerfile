# Две цели: dev — сервер Vite с горячей перезагрузкой (docker-compose.yml),
# prod — собранная статика в Caddy с HTTPS и прокси /api (deploy/docker-compose.prod.yml).
# Базовые образы закреплены по дайджесту; новые дайджесты предлагает Dependabot (ecosystem docker).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM deps AS dev
COPY . .
EXPOSE 5173
# Цель dev — только локальный стенд разработки (docker-compose.yml, порт на 127.0.0.1), на сервер она не
# попадает. Работает от root, как node_modules из стадии deps; прод-образ — стадия prod ниже.
# nosemgrep: dockerfile.security.missing-user.missing-user
CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]

FROM deps AS build
COPY . .
RUN npm run build

FROM caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS prod
# Исправления безопасности для пакетов Alpine выходят чаще, чем образ caddy.
RUN apk upgrade --no-cache
COPY --from=build /app/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
