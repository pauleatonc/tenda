FROM ghcr.io/astral-sh/uv:0.11.29 AS uv

# GCR library mirror avoids Hub / public.ecr.aws rate limits on GHA.
FROM mirror.gcr.io/library/python:3.12.12-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:${PATH}"

# Bump DEBIAN_SECURITY_ASOF when Trivy still reports fixed OS CVEs from a stale
# BuildKit/GHA apt layer (e.g. libpam / zlib / zstd).
ARG DEBIAN_SECURITY_ASOF=2026-12-05
RUN apt-get update \
    && apt-get upgrade --yes \
    && apt-get install --yes --no-install-recommends --only-upgrade \
        libpam-modules \
        libpam-modules-bin \
        libpam-runtime \
        libpam0g \
        libzstd1 \
        zlib1g \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir --upgrade "setuptools>=78.1.1" "wheel>=0.46.2" \
    && groupadd --system tenda \
    && useradd --system --gid tenda --create-home tenda

WORKDIR /app

COPY --from=uv /uv /uvx /bin/
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project \
    && rm -rf /root/.cache/uv

COPY backend/ ./
RUN mkdir -p /app/staticfiles \
    && DJANGO_SETTINGS_MODULE=tenda.settings.local \
       uv run --no-sync python manage.py collectstatic --noinput \
    && chown -R tenda:tenda /app

USER tenda

EXPOSE 8000

CMD ["uvicorn", "tenda.asgi:application", "--host", "0.0.0.0", "--port", "8000"]
