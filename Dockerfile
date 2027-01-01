# Isolated web runtime container (zero host dependencies)
FROM node:22-alpine

WORKDIR /app
COPY package.json ./
COPY scripts ./scripts
COPY web ./web
COPY data ./data

ENV HOST=0.0.0.0
ENV PORT=4173
EXPOSE 4173

CMD ["node", "scripts/serve.mjs"]
