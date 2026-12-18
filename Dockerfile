FROM node:20-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

# Persistent storage root: attach a volume here (e.g. Railway volume mounted at /data)
ENV STORAGE_DIR=/data
ENV PORT=3000
EXPOSE 3000

CMD ["node", "server.js"]
