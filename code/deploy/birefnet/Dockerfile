# syntax=docker/dockerfile:1
# 抠图服务镜像（微信云托管 · 独立服务 · CPU 推理）。
#   构建目标目录（云托管「目标目录」字段）：deploy/birefnet
#   Dockerfile 名称：Dockerfile
#   端口：8080
#
# 模型策略（2026-06 改）：默认 u2netp（≈4.5MB），已 COPY 进镜像 → 【零外部依赖·一键构建】。
#   不再需要把 1GB 模型传对象存储、也不再需要 --build-arg（云托管界面对 build-arg 支持差）。
#   想升级 BiRefNet：把 birefnet-general.onnx 放进 deploy/birefnet/models/，
#   构建后在服务环境变量设 MATTE_ARCH=birefnet + BIREFNET_MODEL_PATH=/app/models/birefnet-general.onnx。

FROM python:3.11-slim AS runtime
WORKDIR /app

# Pillow / onnxruntime 运行所需系统库。
RUN apt-get update \
  && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# 模型随镜像打包（4.5MB，零外部依赖）。server.py 默认读 /app/models/u2netp.onnx。
COPY models/ ./models/
COPY server.py ./server.py

ENV PORT=8080 MATTE_ARCH=u2netp
EXPOSE 8080
CMD ["python3", "server.py"]
