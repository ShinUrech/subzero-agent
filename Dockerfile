# NOT YET BUILT OR TESTED. Check that this base image tag exists and ships Node >= 24 (node:sqlite is needed).
FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV BROWSER_CHANNEL=chromium
CMD ["npx", "tsx", "src/cli.ts"]
