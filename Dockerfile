FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json vite.config.ts ./
COPY src ./src
COPY client ./client
RUN npm run build

FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# dist/ holds the compiled server and, in dist/client, the React bundle it serves.
COPY --from=build /app/dist ./dist
COPY samples ./samples
USER node
EXPOSE 3001
CMD ["node", "dist/server.js"]
