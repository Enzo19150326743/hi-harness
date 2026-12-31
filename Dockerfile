FROM node:22-bookworm AS build
WORKDIR /src
COPY . .
RUN npm install -g pnpm@10.32.1 && \
    pnpm install --frozen-lockfile --ignore-scripts && \
    pnpm build:runtime /opt/hh && chmod -R a+rX,go-w /opt/hh

FROM node:22-bookworm
ARG AGY_BASE=https://storage.googleapis.com/antigravity-public/antigravity-cli
COPY deploy/linux-sandbox/install-agy.sh /usr/local/bin/install-agy
RUN chmod 755 /usr/local/bin/install-agy && npm install -g @openai/codex@0.180.0 && codex --version && npm cache clean --force && \
    install-agy /usr/local/bin && agy --version && \
    install -d -o node -g node -m 0700 /data
COPY --from=build /opt/hh /opt/hh
COPY deploy/linux-sandbox/entrypoint.sh /usr/local/bin/hh-start
RUN chmod 755 /usr/local/bin/hh-start
ENV PATH="/opt/hh:/usr/local/bin:/usr/bin:/bin" HOME=/data/home HH_PORT=8080 HH_GATEWAY_EXPOSURE=lan
USER node
WORKDIR /data
EXPOSE 8080
HEALTHCHECK --interval=20s --timeout=5s --start-period=90s --retries=3 CMD curl -fsS --noproxy '*' "http://127.0.0.1:${HH_PORT}/healthz" || exit 1
ENTRYPOINT ["/usr/local/bin/hh-start"]
