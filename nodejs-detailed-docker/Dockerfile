FROM node:22-alpine

WORKDIR /app
COPY package.json server.js ./

ENV NODE_ENV=production \
    PORT=3000

EXPOSE 3000

# Run as the unprivileged "node" user that ships with the image
USER node

HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1

CMD ["node", "server.js"]
