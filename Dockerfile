# Imagem única para a API e os quatro simuladores (ROLE escolhe o papel).
# Contexto: raiz do repositório (precisa de contracts/fixtures). Executa como usuário não-root.
FROM node:22-alpine
WORKDIR /app
ENV CI=1 NODE_ENV=production \
    DATA_DIR=/app/data \
    FIXTURE_PATH=/app/contracts/fixtures/integration-hub.json
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile
COPY server ./server
COPY shared ./shared
COPY contracts/fixtures/integration-hub.json ./contracts/fixtures/integration-hub.json
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
CMD ["node", "--import", "tsx", "server/src/main.ts"]
