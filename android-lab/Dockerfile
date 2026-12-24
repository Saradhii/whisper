# Android 14, 64-bit only, with the host protected from it (see patch.py)
FROM redroid/redroid:14.0.0_64only-latest@sha256:46478a567194aed24cd0877d4434a9e58b534d4aad30931eb21999a52f2ce131 AS android

FROM python:3-alpine AS patched
COPY --from=android /system/etc/init /img/system/etc/init
COPY --from=android /vendor/etc/init /img/vendor/etc/init
COPY patch.py /
RUN python3 /patch.py /img

FROM android
COPY --from=patched /img/system/etc/init /system/etc/init
COPY --from=patched /img/vendor/etc /vendor/etc
