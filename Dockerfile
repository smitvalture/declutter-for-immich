FROM node:26-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production
EXPOSE 4747
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "server/main.ts"]
