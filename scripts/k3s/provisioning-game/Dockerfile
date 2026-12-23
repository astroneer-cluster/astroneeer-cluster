# Node 24 bookworm-slim
FROM docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
COPY game.ts /fixture/game.ts
RUN mkdir /astrotux && chown 1000:1000 /astrotux \
    && printf '%s\n' '#!/bin/sh' 'exec node /fixture/game.ts' > /entrypoint.sh \
    && chmod 0755 /entrypoint.sh
USER 1000:1000
ENTRYPOINT ["/entrypoint.sh"]
