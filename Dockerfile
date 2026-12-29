# Multi-stage slim production image (zero external server npm runtime deps)
# Extracts Playwright's pre-built static Trace Viewer bundle + Apache-2.0 LICENSE
# so traces open 100% same-origin with zero CORS issues and zero external network calls.
FROM node:24-alpine AS trace-viewer-assets
ARG PLAYWRIGHT_CORE_VERSION=1.52.0
WORKDIR /tmp/tv
RUN npm init -y \
  && npm install --no-save --ignore-scripts "playwright-core@${PLAYWRIGHT_CORE_VERSION}" \
  && mkdir -p /trace-viewer \
  && cp -r node_modules/playwright-core/lib/vite/traceViewer/* /trace-viewer/ \
  && cp node_modules/playwright-core/LICENSE /trace-viewer/LICENSE-PLAYWRIGHT.txt \
  && if [ -f node_modules/playwright-core/NOTICE ]; then cp node_modules/playwright-core/NOTICE /trace-viewer/NOTICE-PLAYWRIGHT.txt; fi

FROM node:24-alpine
WORKDIR /app

COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY server/src ./server/src
COPY --from=trace-viewer-assets /trace-viewer ./trace-viewer

RUN addgroup -S shardpulse && adduser -S shardpulse -G shardpulse \
  && mkdir -p /data/artifacts \
  && chown -R shardpulse:shardpulse /app /data

USER shardpulse

ENV NODE_ENV=production
ENV PORT=4100
ENV HOST=0.0.0.0
ENV SHARDPULSE_DATA_DIR=/data
ENV SHARDPULSE_TRACE_VIEWER_DIR=/app/trace-viewer

EXPOSE 4100

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4100/api/v1/health || exit 1

CMD ["node", "server/src/index.mjs"]
