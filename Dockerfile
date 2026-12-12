FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production IN_CONTAINER=true
RUN mkdir /app/data && chown node:node /app/data
COPY package.json ./
COPY src ./src
COPY web ./web
USER node
ENTRYPOINT ["node", "src/main.ts"]
