ARG CHECKER_IMAGE=astro-checker:local
ARG ROUTER_IMAGE=astro-router:local
FROM ${CHECKER_IMAGE} AS checker
FROM ${ROUTER_IMAGE} AS router

# Node 24 bookworm-slim
FROM docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=checker /usr/local/bin/astro-checker /usr/local/bin/
COPY --from=router /usr/local/bin/astro-router /usr/local/bin/
COPY verify.ts /verify.ts
USER 1000:1000
ENTRYPOINT ["node", "/verify.ts"]
