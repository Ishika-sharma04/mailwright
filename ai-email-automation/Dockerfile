# Dockerfile — package Mailwright as one container for going live.
#
# Build:  docker build -t mailwright .
# Run:    docker run -p 3000:3000 --env-file .env -v mailwright-data:/app/data mailwright
#
# WHY TWO STAGES: the first stage has the build tools (esbuild, TypeScript types)
# and bundles the React app into dist/. The second stage only gets what is needed
# to RUN, which keeps the final image smaller and with fewer packages to patch.
#
# NOTE: written for this project but not built in the environment it was written
# in (no Docker daemon there). See docs/GO_LIVE.md → "If the Docker build fails".

# ---------- stage 1: build the browser app ----------
FROM node:22-slim AS build
WORKDIR /app
# Copy package.json first so Docker can cache the install step between code changes.
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build

# ---------- stage 2: what actually runs ----------
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/app/data/app.db
COPY package.json package-lock.json* ./
# Production dependencies only (tsx runs the TypeScript server directly).
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY src ./src
COPY public ./public
COPY tsconfig.json tsconfig.server.json ./
# The SQLite database lives here. Mount a persistent volume/disk at /app/data,
# otherwise every redeploy starts with an empty database.
RUN mkdir -p /app/data && chown -R node:node /app/data
# Never run as root inside the container.
USER node
EXPOSE 3000
# The platform (or `docker ps`) can see whether the app is healthy.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["npm", "run", "start:prod"]
