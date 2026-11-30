# Production image for hosting (e.g. ClouDAWG). No npm install needed: the app has no dependencies.
FROM node:24-alpine

# The app has no dependencies and never runs npm/yarn, so drop them (and their bundled packages,
# which carry known vulnerabilities) and take the latest Alpine security updates.
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DB_PATH=/data/hotel.db

COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts

USER node
EXPOSE 8080
CMD ["node", "server.js"]
