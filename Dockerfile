# LOOM (ex-Onde) — image Docker pour NAS (TrueNAS Scale, Synology, etc.)
FROM python:3.12-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates git \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY loom ./loom
COPY onde ./onde
COPY onde_app.py .

# Le conteneur n'a ni écran ni enceinte : mode « enceinte Pi » désactivé.
# LOOM_* d'abord ; les anciennes variables ONDE_* restent reconnues (compat).
ENV LOOM_HOST=0.0.0.0 \
    LOOM_PORT=30800 \
    LOOM_PI_PLAYER=0 \
    LOOM_MUSIC_DIR=/music \
    LOOM_DATA_DIR=/data \
    PYTHONUNBUFFERED=1

EXPOSE 30800
VOLUME ["/music", "/data"]

# `python -m onde` passe par le shim de compat qui lance `loom`.
CMD ["python", "-m", "onde"]
