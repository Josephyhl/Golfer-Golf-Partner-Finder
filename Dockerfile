# Golfer: one Node process serving the page and the API, with SQLite on a mounted volume.
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app

# Install dependencies first, so code changes don't reinstall them.
COPY package.json package-lock.json ./
COPY client/package.json client/
COPY server/package.json server/
COPY shared/package.json shared/
RUN npm ci --omit=dev && npm cache clean --force

COPY client client
COPY server server
COPY shared shared

EXPOSE 8080
CMD ["node", "server/index.js"]
