FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json LICENSE THIRD_PARTY_NOTICES.md ./
RUN npm ci
COPY scripts/build-vendor.mjs scripts/build-vendor.mjs
COPY dist/ dist/
RUN npm run vendor

FROM node:24-bookworm-slim AS runtime
ARG FLOWLINE_VERSION=dev
ARG FLOWLINE_REVISION=unknown
LABEL org.opencontainers.image.version=$FLOWLINE_VERSION org.opencontainers.image.revision=$FLOWLINE_REVISION org.opencontainers.image.source=https://github.com/xiaankang/flowline
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 FLOWLINE_DATA_DIR=/app/data
WORKDIR /app
COPY package.json package-lock.json LICENSE THIRD_PARTY_NOTICES.md ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
    && mkdir -p /app/data && chown node:node /app/data
COPY --from=build /app/dist/ dist/
COPY worker/ worker/
COPY server/ server/
COPY drizzle/ drizzle/
COPY scripts/backup.mjs scripts/backup-set.mjs scripts/backup-rotate.mjs scripts/restore.mjs scripts/diagnose.mjs scripts/install-runtime.mjs scripts/image-identity.mjs scripts/reset-password.mjs scripts/
COPY server.mjs ./
USER node
EXPOSE 4173
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const http=require('node:http');const req=http.get({hostname:'127.0.0.1',port:process.env.PORT,path:'/api/health',headers:{Host:new URL(process.env.FLOWLINE_PUBLIC_ORIGIN||'http://localhost:4173').host}},r=>{r.resume();process.exit(r.statusCode===200?0:1)});req.setTimeout(4000,()=>req.destroy());req.on('error',()=>process.exit(1))"
CMD ["node", "server.mjs"]
