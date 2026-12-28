FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && npm ci --omit=dev && apt-get purge -y git && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY server.mjs auth-hash.mjs deliver.mjs context.mjs mail.mjs ./
EXPOSE 8080
CMD ["node", "server.mjs"]
