# Build from the repository root: docker build -f services/ml/Dockerfile .
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /bin/uv
# lightgbm needs OpenMP.
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 \
  && rm -rf /var/lib/apt/lists/*
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PYTHONUNBUFFERED=1 \
  MODEL_DIR=/models HF_HOME=/models/hf SURGE_EMBEDDER=bge-m3
WORKDIR /app

# Dependencies first (CPU torch via the embeddings extra), then the code.
COPY services/ml/pyproject.toml services/ml/uv.lock ./
RUN uv sync --frozen --no-dev --extra embeddings --no-install-project
COPY services/ml/surge_ml surge_ml
RUN uv sync --frozen --no-dev --extra embeddings

# Model files and the BGE-M3 weights (downloaded on first start, about 2.3 GB)
# live on the Railway volume mounted at /models.
CMD ["/app/.venv/bin/python", "-m", "surge_ml.worker"]
