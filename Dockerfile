FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.6.4 --activate
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @flow/reader build

FROM nginx:stable-alpine AS runner
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/reader/out /usr/share/nginx/html
EXPOSE 80
