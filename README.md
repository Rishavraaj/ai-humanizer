# AI Humanizer

Detects how AI-sounding a piece of text reads, then rewrites it on repeat
until the score hits 0%.

- **`eve/`** — backend agent, built on [eve](https://eve.dev) (Vercel's
  durable-agent framework). The model is served off a ChatGPT subscription
  login via the Codex CLI (`chatgpt()` in `agent/agent.ts`), not a metered
  OpenAI API key. `agent/tools/detect_ai.ts` is a deterministic heuristic
  scorer over the 26 "Signs of AI writing" patterns
  ([Wikipedia](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing));
  `agent/instructions.md` has the agent call it, rewrite, and call it again
  until the score is 0 or it hits the iteration cap.
- **`web/`** — Next.js 16 frontend. `app/api/humanize/route.ts` calls the
  eve backend server-to-server and relays progress to the browser as
  Server-Sent Events; `app/humanizer-form.tsx` is the UI.

Both are independent Node projects, each with its own `Dockerfile` and
`fly.toml`, deployed as two separate Fly apps.

## Local development

```bash
cd eve && npm install && npx eve dev    # opens the eve TUI, needs /login once
cd web && npm install && npm run dev    # needs eve/.env.local + web/.env.local set
```

Copy `eve/.env.local.example` → `eve/.env.local` and
`web/.env.local.example` → `web/.env.local`, and give both the same
`ROUTE_AUTH_BASIC_PASSWORD` / `EVE_BASIC_AUTH_PASSWORD` value.

## Deploy to Fly

Each app deploys with its own Dockerfile (not `eve deploy`, which refuses to
ship a `chatgpt()` model because its login is local to this machine):

```bash
# eve backend
cd eve
fly launch --no-deploy        # first time only; keep the generated fly.toml
fly volumes create eve_codex_home --region sin --size 1
fly secrets set ROUTE_AUTH_BASIC_PASSWORD="$(openssl rand -hex 32)"
fly deploy

# copy this machine's already-logged-in Codex login onto the new volume,
# so the deployed process inherits it instead of needing a fresh sign-in:
fly ssh sftp shell -a ai-humanizer-eve
# in the sftp shell:
#   mkdir /data/codex-home
#   put ~/.codex/auth.json /data/codex-home/auth.json

# web frontend
cd ../web
fly launch --no-deploy        # first time only
fly secrets set EVE_URL="https://ai-humanizer-eve.fly.dev" \
  EVE_BASIC_AUTH_PASSWORD="<same value as ROUTE_AUTH_BASIC_PASSWORD above>"
fly deploy
```

The eve app must stay at exactly one running machine
(`min_machines_running = 1`, no `fly scale count` above 1): Codex refresh
tokens are single-use, so two machines sharing the login would race to
revoke each other.
