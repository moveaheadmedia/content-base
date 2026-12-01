# Content Base: Node 24 (built-in SQLite), no npm packages to install.
FROM node:24-alpine
ENV NODE_ENV=production PORT=3000 DATA_DIR=/data TEAM_TIMEZONE=Asia/Bangkok
WORKDIR /app
COPY package.json ./
COPY index.html ./
COPY assets ./assets
COPY server ./server
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
