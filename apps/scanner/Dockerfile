# Upload scanner: Debian 13 + ClamAV from Debian packages + standard library Python.
# Multi-arch base (amd64 for Vercel, arm64 for local work), pinned by index digest.
FROM debian:13-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1

# Packages are pinned to the minor line Debian ships; an exact pin would break the daily
# rebuild the day a security update replaces the old file.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      clamav-daemon=1.4.* clamav-freshclam=1.4.* python3=3.13.* ca-certificates \
 && apt-get clean \
 && rm -rf /var/lib/apt/lists/* /var/log/clamav/* /usr/share/doc /usr/share/man

COPY freshclam.conf /etc/clamav/freshclam.conf

# The virus library is downloaded ONCE, here, with freshclam (never curl or wget, never at
# container start). DB_STAMP is the build date (the daily rebuild passes it, for example
# --build-arg DB_STAMP=2026-11-29), so a cached copy is never reused on a new day.
# Afterwards the library belongs to root and is read-only for the service user.
ARG DB_STAMP=unset
RUN mkdir -p /run/clamav /var/lib/clamav \
 && chown clamav:clamav /run/clamav /var/lib/clamav \
 && echo "library build date ${DB_STAMP}" \
 && freshclam --quiet \
 && rm -f /var/lib/clamav/freshclam.dat /var/lib/clamav/mirrors.dat \
 && chown -R root:root /var/lib/clamav \
 && chmod 755 /var/lib/clamav \
 && find /var/lib/clamav -type f -exec chmod 644 {} +

# The build fails when a library file is missing or the daily file is over 3 days old.
# At run time the service refuses to scan once it is older than LIBRARY_MAX_AGE_DAYS.
COPY app/scanlib.py app/dbinfo.py /app/
RUN python3 /app/dbinfo.py /var/lib/clamav 3

COPY clamd.conf /etc/clamav/clamd.conf
COPY app/walker.py app/server.py /app/

USER clamav
ENV PORT=8080
EXPOSE 8080
WORKDIR /app
CMD ["python3", "/app/server.py"]
