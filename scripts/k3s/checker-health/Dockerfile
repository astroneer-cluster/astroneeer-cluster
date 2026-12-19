ARG CHECKER_IMAGE=astro-checker:local
ARG ROUTER_IMAGE=astro-router:local
FROM ${CHECKER_IMAGE} AS checker
FROM ${ROUTER_IMAGE} AS router

FROM python:3.12-slim
COPY --from=checker /usr/local/bin/astro-checker /usr/local/bin/
COPY --from=router /usr/local/bin/astro-router /usr/local/bin/
COPY verify.py /verify.py
USER 1000:1000
ENTRYPOINT ["python", "-B", "/verify.py"]
