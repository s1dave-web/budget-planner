# Dependencies are installed on the build machine's own architecture (no emulation) for the target platform:
# everything is plain JavaScript apart from pdf.js's optional canvas binary, which npm picks by --os/--cpu/--libc.
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN cpu=$([ "$TARGETARCH" = "amd64" ] && echo x64 || echo "$TARGETARCH") \
 && npm ci --omit=dev --no-audit --no-fund --os=linux --cpu="$cpu" --libc=musl \
 && npm cache clean --force

FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache tzdata
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY server.js ./
COPY lib ./lib
COPY public ./public
COPY seed ./seed
ENV NODE_ENV=production PORT=1212 DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 1212
VOLUME /data
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:1212/healthz || exit 1
CMD ["node", "server.js"]
