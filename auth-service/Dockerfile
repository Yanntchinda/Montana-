FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server.cjs security.cjs ./
USER node
EXPOSE 8080
CMD ["node", "server.cjs"]
