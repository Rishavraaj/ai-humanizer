// Thin server-side client for the eve backend's /eve/v1 session API
// (node_modules/eve/docs/channels/_parts/eve/session-routes.mdx in the eve/
// project). Only ever called from a Next.js server route, never the
// browser: the Basic-auth secret below must not reach the client bundle.
//
// eve has exactly one job per call here: rewrite the given text and reply
// with it, plain (see eve/agent/instructions.md). Scoring and the
// detect-rewrite loop live in app/api/humanize/route.ts, not in eve — see
// lib/detect-ai.ts for why.

interface EveConfig {
  baseUrl: string;
  basicAuthPassword: string;
}

function readConfig(): EveConfig {
  const baseUrl = process.env.EVE_URL;
  const basicAuthPassword = process.env.EVE_BASIC_AUTH_PASSWORD;
  if (!baseUrl) throw new Error("EVE_URL is not set");
  if (!basicAuthPassword) throw new Error("EVE_BASIC_AUTH_PASSWORD is not set");
  return { baseUrl: baseUrl.replace(/\/+$/, ""), basicAuthPassword };
}

function authHeader(config: EveConfig): string {
  // Matches the username eve/agent/channels/eve.ts's httpBasic() expects.
  return `Basic ${Buffer.from(`eve:${config.basicAuthPassword}`).toString("base64")}`;
}

/** One parsed line from a session's newline-delimited JSON event stream. */
type StreamEvent = Record<string, unknown>;

function extractReplyText(event: StreamEvent): string | null {
  const facts = (event as { facts?: unknown[] }).facts;
  if (!Array.isArray(facts)) return null;
  for (const fact of facts) {
    if ((fact as { type?: string }).type !== "content.completed") continue;
    const data = (fact as { data?: unknown }).data as
      | { kind?: string; value?: string }
      | undefined;
    if (data && data.kind === "text" && typeof data.value === "string") return data.value;
  }
  return null;
}

/**
 * Sends `text` to eve in a fresh, one-off session and returns its rewritten
 * reply. Each call is its own session (not a follow-up on a shared one) so
 * a long humanize job doesn't grow one conversation's context across
 * passes — every pass is independent, stateless work for eve.
 */
export async function rewriteOnce(text: string, signal?: AbortSignal): Promise<string> {
  const config = readConfig();
  const headers = { "content-type": "application/json", authorization: authHeader(config) };

  const createResponse = await fetch(`${config.baseUrl}/eve/v1/session`, {
    method: "POST",
    headers,
    body: JSON.stringify({ message: text }),
    signal,
  });
  if (!createResponse.ok) {
    throw new Error(`eve session create failed: HTTP ${createResponse.status}`);
  }
  const created = (await createResponse.json()) as {
    ok: boolean;
    sessionId?: string;
    error?: string;
  };
  if (!created.ok || !created.sessionId) {
    throw new Error(`eve session create rejected: ${created.error ?? "unknown error"}`);
  }

  const streamResponse = await fetch(
    `${config.baseUrl}/eve/v1/session/${created.sessionId}/stream`,
    { headers: { authorization: authHeader(config) }, signal },
  );
  if (!streamResponse.ok || !streamResponse.body) {
    throw new Error(`eve session stream failed: HTTP ${streamResponse.status}`);
  }

  const reader = streamResponse.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let reply: string | null = null;
  try {
    // The stream defaults to following the session indefinitely (it would
    // stay open waiting for a follow-up that never comes, since each call
    // here is a one-off session), so stop reading the instant the agent's
    // one and only reply arrives instead of waiting for the connection to
    // close on its own.
    readLoop: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineAt = buffer.indexOf("\n");
      while (newlineAt !== -1) {
        const line = buffer.slice(0, newlineAt).trim();
        buffer = buffer.slice(newlineAt + 1);
        if (line) {
          const text = extractReplyText(JSON.parse(line) as StreamEvent);
          if (text !== null) {
            reply = text;
            break readLoop;
          }
        }
        newlineAt = buffer.indexOf("\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  if (reply === null) {
    throw new Error("eve ended the session without a reply");
  }
  return reply;
}
