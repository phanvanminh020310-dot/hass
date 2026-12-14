# Hass ERP — image API và Web (M10 đóng gói vận hành).
# Build: docker build --target api -t hass-api . / --target web -t hass-web .
# Hoặc dùng docker-compose.yml (postgres + api + web).

FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /app
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json .npmrc ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/meta/package.json packages/meta/
COPY packages/testkit/package.json packages/testkit/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @hass/testkit build
RUN pnpm --filter @hass/core --filter @hass/meta --filter @hass/db \
      --filter @hass/ui --filter @hass/api --filter @hass/web build

# API: image Playwright có sẵn Chromium cho xuất PDF (ADR-011).
FROM mcr.microsoft.com/playwright:v1.66.0-noble AS api
ENV NODE_ENV=production PORT=4000 \
    ATTACHMENT_STORAGE_DIR=/data/attachments
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/apps/api ./apps/api
COPY --from=build /app/packages ./packages
RUN mkdir -p /data/attachments && chown -R pwuser:pwuser /data /app
USER pwuser
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/server.js"]

# Web: Next.js production server.
FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production PORT=3000 PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=build /app/apps/web ./apps/web
COPY --from=build /app/packages/ui ./packages/ui
COPY --from=build /app/packages/core ./packages/core
COPY --from=build /app/packages/meta ./packages/meta
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "--filter", "@hass/web", "start"]
