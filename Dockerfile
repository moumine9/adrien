# Adrien, self-hosted: the read-only API and web visualizer for a decision log. See docs/self-hosting.md.
# Installed on the machine that builds, whatever the image is for: the package is plain JavaScript, and npm on
# Node 26 appears to crash now and then when an arm64 processor is emulated.
FROM --platform=$BUILDPLATFORM node:26-slim AS package

# The package to install, with its version: --build-arg ADRIEN_PACKAGE=adrien@<version>. There is no default, so an
# image always holds a version someone chose; the release workflow passes the version of the tag it builds.
ARG ADRIEN_PACKAGE
RUN test -n "$ADRIEN_PACKAGE" \
 || { echo "Pass the version to install: --build-arg ADRIEN_PACKAGE=adrien@<version>" >&2; exit 1; }
RUN npm install --global "${ADRIEN_PACKAGE}"

FROM node:26-slim

# git is how Adrien reads a log's default branch and follows a remote one. git refuses a repository that another user
# owns, and a log mounted at /log usually belongs to the host's user, so git trusts /log and /data and nothing else. The
# clones under /data/cache are made by the user that runs the server, so they need no entry. git matches these
# paths whole: a log mounted below /log, such as /log/web, is not trusted.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && git config --system --add safe.directory /log \
 && git config --system --add safe.directory /data

COPY --from=package /usr/local/lib/node_modules/adrien /usr/local/lib/node_modules/adrien
RUN ln -s ../lib/node_modules/adrien/dist/index.js /usr/local/bin/adrien

# /data holds the cached clone of a remote log; /log is where a local log is mounted.
ENV ADRIEN_HOME=/data
RUN mkdir -p /data /log && chown node:node /data /log
USER node
WORKDIR /log

EXPOSE 4310
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:4310/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# Beyond the machine, serve refuses to start without ADRIEN_TOKEN (or --no-auth behind an authenticating proxy).
ENTRYPOINT ["adrien"]
CMD ["serve", "--host", "0.0.0.0"]
