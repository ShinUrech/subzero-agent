# NOT YET BUILT OR TESTED. Check that this base image tag exists and ships Node >= 24 (node:sqlite is needed).
FROM mcr.microsoft.com/playwright:v1.64.1-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV BROWSER_CHANNEL=chromium
# Product mode server. For the experiment CLI use: docker run ... npx tsx src/cli.ts dryrun ...
EXPOSE 8787
CMD ["npx", "tsx", "src/serve.ts"]
