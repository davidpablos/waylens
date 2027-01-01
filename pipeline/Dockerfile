# Isolated Python offline pipeline container (optional alternative to local uv venv)
FROM ghcr.io/astral-sh/uv:python3.12-bookworm-slim

WORKDIR /workspace/pipeline
COPY pipeline/pyproject.toml ./
RUN uv sync --no-install-project

COPY pipeline/src ./src
COPY pipeline/tests ./tests
RUN uv sync

ENTRYPOINT ["uv", "run", "waylens-build"]
CMD ["--city", "madrid", "--out-dir", "/workspace/data"]
