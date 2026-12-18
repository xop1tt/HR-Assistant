# Две цели: dev — сервер Vite с горячей перезагрузкой (docker-compose.yml),
# prod — собранная статика в Caddy с HTTPS и прокси /api (deploy/docker-compose.prod.yml).
FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM deps AS dev
COPY . .
EXPOSE 5173
CMD ["npx", "vite", "--host", "0.0.0.0", "--port", "5173"]

FROM deps AS build
COPY . .
RUN npm run build

FROM caddy:2-alpine AS prod
# Исправления безопасности для пакетов Alpine выходят чаще, чем образ caddy.
RUN apk upgrade --no-cache
COPY --from=build /app/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile
