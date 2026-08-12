FROM docker.1ms.run/library/node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90

ARG H_LITE_SOURCE_COMMIT=unknown
ENV NODE_ENV=production \
    H_LITE_SOURCE_COMMIT=${H_LITE_SOURCE_COMMIT}
LABEL org.opencontainers.image.revision=${H_LITE_SOURCE_COMMIT}
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY company-qnap-lite.mjs ./
COPY lib/company-agent-core-client.mjs lib/company-action-gateway-client.mjs lib/company-feishu-directory.mjs lib/company-feishu-transport.mjs lib/company-qnap-lite-profile.mjs lib/safe-logger.mjs lib/sqlite-event-store.mjs ./lib/
COPY ops/sync-company-directory.mjs ./ops/
COPY ops/goal7-authority-canary.mjs ./ops/

RUN groupadd --system --gid 10002 hlite \
  && useradd --system --uid 10002 --gid hlite --home-dir /var/lib/h-lite hlite \
  && mkdir -p /var/lib/h-lite/state \
  && chmod -R a+rX /app \
  && chown -R hlite:hlite /var/lib/h-lite

USER 10002:10002
EXPOSE 8081

CMD ["node", "company-qnap-lite.mjs"]
