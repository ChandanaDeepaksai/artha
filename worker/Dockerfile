# Container image for the Artha Trade worker (build from the repository root):
#   docker build -f worker/Dockerfile -t artha-trade-worker .
#   docker run -d --restart=always --env-file worker/.env artha-trade-worker
FROM node:22-alpine
WORKDIR /app
COPY public/js/lib ./public/js/lib
COPY public/trade/js/core ./public/trade/js/core
COPY worker ./worker
WORKDIR /app/worker
USER node
CMD ["node", "index.js"]
