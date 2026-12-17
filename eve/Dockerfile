# Two-stage build: compile the agent with the full toolchain, then ship a
# slim runtime image that only needs Node and the Codex CLI binary.

FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# No Docker daemon is reachable during this build and this agent has no
# sandbox/file tools, so eve records no sandbox provider — nothing to select
# explicitly here (see node_modules/eve/docs/guides/deployment/index.md).
RUN npx eve build

# ---

FROM node:26-slim

# Debian-based, not Alpine: the Codex CLI below ships a prebuilt binary
# linked against glibc.
RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs --create-home --home-dir /home/eve eve

# The Codex CLI, used here as the agent's MODEL credential (see agent.ts),
# not as a coding tool: chatgpt() spawns `codex app-server --stdio` and asks
# it for an access token instead of reading OPENAI_API_KEY. Pinned so a
# rebuild can't silently move to a release this app hasn't been run against.
# `codex --version` needs no login, so it's a real check that the
# platform-native optional dependency actually resolved.
RUN npm install --global @openai/codex@0.178.0 && codex --version

WORKDIR /app
# WORKDIR creates /app as root; the local Workflow world writes
# .eve/.workflow-data under it at runtime as the eve user, so the directory
# itself needs to be writable, not just the files copied into it.
RUN chown eve:nodejs /app
COPY --chown=eve:nodejs package.json package-lock.json tsconfig.json ./
RUN npm ci --omit=dev
# `eve start` looks for the agent/ project source next to .output/, not just
# the compiled output (node_modules/eve/docs/guides/deployment/self-hosting/
# index.md: "copy the app source, .output/, and installed dependencies
# together") — copying only .output fails at boot with "found no agent files".
COPY --from=build --chown=eve:nodejs /app/agent ./agent
COPY --from=build --chown=eve:nodejs /app/.output ./.output

# Where the Codex login lives. Created here so a container started without
# the Fly Volume mounted (e.g. a local smoke test) still gets a writable,
# correctly owned directory instead of failing on a missing path.
RUN mkdir -p /data/codex-home && chown eve:nodejs /data/codex-home

USER eve

ENV HOME=/home/eve
# The Codex CLI reads/rewrites its login here on every refresh. Must point
# at the Fly Volume mount (see fly.toml), not ephemeral container storage.
ENV CODEX_HOME=/data/codex-home
ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

EXPOSE 3000

CMD ["npx", "eve", "start", "--host", "0.0.0.0"]
