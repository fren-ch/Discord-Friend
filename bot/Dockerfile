FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src

USER node

# Run node directly so it receives the stop signal and can shut down cleanly.
CMD ["node", "src/index.js"]
