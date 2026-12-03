FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache tzdata
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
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
