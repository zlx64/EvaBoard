# Build the client, then run the API and static server on plain Node (no runtime dependencies).
# The build stage runs on the runner's own platform: its output is plain JS/CSS, so multi-arch images
# only need the small runtime stage per architecture.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./
USER node
EXPOSE 7660
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://${EVABOARD_HOST:-127.0.0.1}:${EVABOARD_PORT:-7660}/healthz" || exit 1
CMD ["node", "server/index.ts"]
