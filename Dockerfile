# GreenHouse Mobile Agent. NOTE: written and syntax-checked but NOT built/run yet (the Docker daemon was off while developing).
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PORT=8787 \
    AGENT_CONFIG=/app/config/agent.config.yaml \
    DATA_DIR=/app/data
# git + ssh: fetch the repos and push agent branches; tini: reap the child processes (claude, vite, chromium)
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*
# Claude Code CLI (sign in once with: docker compose run --rm agent claude auth login)
RUN npm install -g @anthropic-ai/claude-code
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
    && npx playwright-core install --with-deps chromium \
    && chmod -R a+rX /ms-playwright
COPY --from=build /app/dist ./dist
COPY runtime ./runtime
COPY schemas ./schemas
COPY memory ./memory
COPY config ./config
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
