# Production image for hosting (e.g. ClouDAWG). No npm install needed: the app has no dependencies.
FROM node:24-alpine

# The app has no dependencies and never runs npm/yarn, so drop them (and their bundled packages,
# which carry known vulnerabilities) and take the latest Alpine security updates.
# tzdata: SQLite's 'localtime' and Node read the hotel's time zone from it (the hotel is in Baku, UTC+4).
# tesseract: reads the name and numbers from a photo of the guest's ID (src/idcard.js).
RUN apk upgrade --no-cache \
 && apk add --no-cache tzdata tesseract-ocr tesseract-ocr-data-eng tesseract-ocr-data-aze \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

WORKDIR /app
ENV NODE_ENV=production \
    TZ=Asia/Baku \
    TRUST_PROXY=1 \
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
