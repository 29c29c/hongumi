FROM node:22-bookworm-slim
ARG HONGGUO_COMMIT=c8b6c61e709fec5145490fbcb77fbca30eaa199d
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN git init && git remote add origin https://github.com/sunnysky123/hongguo-web.git && git fetch --depth=1 origin "$HONGGUO_COMMIT" && git checkout --detach FETCH_HEAD && rm -rf .git
COPY enable-relations.cjs metadata-search.cjs metadata-detail.cjs account-sign.cjs /tmp/
RUN node /tmp/enable-relations.cjs /app
RUN node -e "const fs=require('fs');const p='server/config/config.json';const c=JSON.parse(fs.readFileSync(p,'utf8'));c.api.host='0.0.0.0';c.launcher.open_browser=false;fs.writeFileSync(p,JSON.stringify(c,null,2))" && chown -R node:node /app
USER node
ENV BIND_HOST=0.0.0.0 PORT=8000
EXPOSE 8000
CMD ["node", "server/src/main.js"]
