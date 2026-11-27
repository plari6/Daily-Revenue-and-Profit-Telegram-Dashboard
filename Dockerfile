FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
ENV DATA_DIR=/data
VOLUME ["/data"]
# Daily/weekly/monthly reports + Telegram commands. For many clients: mount a folder of
# client .env files and use: ["node","bin/revpulse.js","schedule","--with-bot","--clients","/clients"]
CMD ["node", "bin/revpulse.js", "schedule", "--with-bot"]
