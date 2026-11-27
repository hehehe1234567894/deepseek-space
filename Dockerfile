# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE} AS build
WORKDIR /opt/deepseek-space
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates g++ make python3 \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM ${NODE_IMAGE}
WORKDIR /opt/deepseek-space
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates chromium fonts-noto-cjk nano xauth xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /state \
    && install -m 0600 -o node -g node /dev/null /state/.volume
COPY --from=build /opt/deepseek-space/dist ./dist
COPY --from=build /opt/deepseek-space/node_modules ./node_modules
COPY package.json config.example.yaml persona.example.yaml cordis.patch.yml ./
COPY src/accounts/text-only-executor.mjs ./src/accounts/
COPY deploy/bootstrap.mjs ./deploy/
COPY --chmod=755 deploy/run ./deploy/run
RUN ln -s /opt/deepseek-space/deploy/run /usr/local/bin/deepseek-space
ENV DSH_SPACE_STATE_DIR=/state DSH_SPACE_DEPLOYMENT=container CHROME_EXECUTABLE_PATH=/usr/bin/chromium
USER node
ENTRYPOINT ["/opt/deepseek-space/deploy/run"]
CMD ["accounts", "web"]
