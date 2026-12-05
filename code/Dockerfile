# syntax=docker/dockerfile:1
# Moodmold China 线 · 微信云托管 Node API 容器。
# 重要：在 linux/amd64 下构建（云托管跑 x64；sharp 0.34 + libvips 预编译需匹配平台）。
#   docker buildx build --platform linux/amd64 -t moodmold-api:latest .
# 用 glibc 的 bookworm（非 alpine/musl），sharp 预编译走 linux-x64 glibc。

# ---- 依赖层：在 Linux 下重新装，确保 @img/sharp-linux-x64 被拉下来（绝不复用宿主 mac arm64 的 node_modules）----
FROM node:20-bookworm-slim AS deps
WORKDIR /app
# 国内构建必须换淘宝镜像 + 容错重试：默认 registry.npmjs.org 在腾讯云/国内构建器常超时失败，
# 且 Docker 构建在隔离容器内、不继承宿主 npm 配置，故必须在镜像内显式设置。
RUN npm config set registry https://registry.npmmirror.com \
  && npm config set fetch-retries 5 \
  && npm config set fetch-retry-mintimeout 20000 \
  && npm config set fetch-retry-maxtimeout 180000 \
  && npm config set fetch-timeout 300000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
# 容器专用依赖（运行时动态 import，用 --no-save 装入镜像而不改 package.json/lock，避免污染 Vercel 海外线）：
#   · 腾讯云 COS SDK：STORAGE_PROVIDER=cos-cloudrun(自带免密钥)/cos(永久密钥) 都用它
#   · pg：DB_DRIVER=pg 时 lib/db.js 用 node-postgres 直连境内 Postgres（Neon 驱动连不上标准 TCP）
#   ⚠️ 锁定确切版本（上次 exit 1 的真因：cos-nodejs-sdk-v5 的最新版是 2.15.4，"v5" 是包名不是版本号，
#      旧写法 @^5 匹配不到任何版本而报错）。按 §3 不用火山 TOS，已去掉 @volcengine/tos-sdk。
RUN npm install --no-save --no-audit --no-fund cos-nodejs-sdk-v5@2.15.4 pg@8.21.0

# ---- 运行层 ----
FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=80
COPY --from=deps /app/node_modules ./node_modules
# 保持目录结构：handler 的相对 import（../../lib）按 handler 文件位置解析，server.js 必须在根。
COPY server.js ./server.js
COPY package.json ./package.json
COPY api ./api
COPY lib ./lib
COPY sql ./sql
# 说明：api/matte.py 是 Python，Node 服务不路由它（抠图走独立 BiRefNet 服务，见 deploy/birefnet/）。
#       拷进来无害，也可在 .dockerignore 排除。
EXPOSE 80
# 以 root 运行（云托管惯例，官方示例亦 root@80）：非特权用户(USER node)无法绑定 <1024 端口，
# 会 `listen EACCES 0.0.0.0:80`。容器已被平台隔离，内测期 root@80 可接受；若日后改非 root 需配 PORT>=1024。
CMD ["node", "server.js"]

# 构建后自检 sharp（防平台不匹配）：
#   docker run --rm --platform linux/amd64 moodmold-api node -e "require('sharp');console.log('sharp ok')"
