# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV CI=true

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@10.18.3

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY scripts ./scripts

RUN pnpm install --frozen-lockfile \
    && pnpm build

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV CROWN_FORMS_HOST=0.0.0.0
ENV CROWN_FORMS_PORT=3000
ENV CROWN_FORMS_DATABASE=/data/crownforms.sqlite
ENV CROWN_FORMS_UPLOADS_DIR=/data/uploads
ENV CROWN_FORMS_SCHEDULED_EXPORTS_DIR=/data/exports

WORKDIR /app

COPY --from=build /app /app

RUN mkdir -p /data/uploads /data/exports /app/forms \
    && chown -R node:node /data /app

USER node

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/readyz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "packages/host/dist/cli.js", "--host", "0.0.0.0", "--port", "3000", "--forms", "/app/forms"]
