FROM python:3.12-slim
COPY game.py /fixture/game.py
RUN mkdir /astrotux && chown 1000:1000 /astrotux \
    && printf '%s\n' '#!/bin/sh' 'exec python3 /fixture/game.py' > /entrypoint.sh \
    && chmod 0755 /entrypoint.sh
ENV PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
ENTRYPOINT ["/entrypoint.sh"]
