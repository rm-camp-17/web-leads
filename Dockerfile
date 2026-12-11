# syntax=docker/dockerfile:1
# Production image for Fly.io (docs/MOVE-TO-FLY.md). Replit does not use this file.
# Node 20, as .replit's nodejs-20 module. Two stages: install production dependencies, then a
# small runtime that runs as the unprivileged "node" user.

ARG NODE_VERSION=20

FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
# Every file index.js loads at runtime. test/dockerfile.test.js fails if one is missing here.
COPY package.json index.js credentials.js db.js error-monitor.js field-normalizer.js hubspot.js notifications.js routing-config.js routing-engine.js sms.js ./
USER node
EXPOSE 8080
CMD ["node", "index.js"]
