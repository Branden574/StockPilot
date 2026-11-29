# Upload scanner: Debian 13 + ClamAV from Debian packages + standard library Python.
# Multi-arch base (amd64 for Vercel, arm64 for local work), pinned by index digest.
FROM debian:13-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

# Packages are pinned to the minor line Debian ships; an exact pin would break the daily
# rebuild the day a security update replaces the old file.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      clamav-daemon=1.4.* clamav-freshclam=1.4.* python3=3.13.* ca-certificates \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /var/log/clamav/* /usr/share/doc /usr/share/man

COPY freshclam.conf /etc/clamav/freshclam.conf
COPY app/scanlib.py app/dbinfo.py /app/

# The virus library is downloaded ONCE, here, with freshclam (never curl or wget, never at
# container start). The build fails when a file is missing or the daily file is over 7 days old.
# Change DB_STAMP (or build with --no-cache) to force a new download when layers are cached.
ARG DB_STAMP=0
RUN mkdir -p /run/clamav /var/lib/clamav \
 && chown clamav:clamav /run/clamav /var/lib/clamav \
 && echo "library stamp ${DB_STAMP}" \
 && freshclam --quiet \
 && python3 /app/dbinfo.py /var/lib/clamav 7 /app/db-info.json \
 && chown -R clamav:clamav /var/lib/clamav

COPY clamd.conf /etc/clamav/clamd.conf
COPY app/server.py /app/server.py

USER clamav
ENV PORT=8080 PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8080
WORKDIR /app
CMD ["python3", "/app/server.py"]
