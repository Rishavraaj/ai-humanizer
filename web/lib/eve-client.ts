// Thin server-side client for the eve backend's /eve/v1 session API
// (node_modules/eve/docs/channels/_parts/eve/session-routes.mdx in the eve/
// project). Only ever called from a Next.js server route, never the
// browser: the Basic-auth secret below must not reach the client bundle.

export interface Iteration {
  pass: number;
  score: number;
  matches: string[];
}

export interface HumanizeResult {
  final: string;
  iterations: Iteration[];
}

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

/** Creates a session and starts its first turn with `text`. */
export async function createHumanizeSession(text: string): Promise<string> {
  const config = readConfig();
  const response = await fetch(`${config.baseUrl}/eve/v1/session`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: authHeader(config),
    },
    body: JSON.stringify({ message: text }),
  });
  if (!response.ok) {
    throw new Error(`eve session create failed: HTTP ${response.status}`);
  }
  const body = (await response.json()) as { ok: boolean; sessionId?: string; error?: string };
  if (!body.ok || !body.sessionId) {
    throw new Error(`eve session create rejected: ${body.error ?? "unknown error"}`);
  }
  return body.sessionId;
}

/** A parsed line from the session's newline-delimited JSON event stream. */
export type StreamEvent = Record<string, unknown>;

/**
 * Opens the session's NDJSON stream and yields each parsed line as it
 * arrives, so a caller can relay live progress (e.g. as Server-Sent Events)
 * instead of blocking until the turn finishes.
 */
export async function* streamHumanizeSession(
  sessionId: string,
  signal?: AbortSignal,
): AsyncGenerator<StreamEvent> {
  const config = readConfig();
  const response = await fetch(`${config.baseUrl}/eve/v1/session/${sessionId}/stream`, {
    headers: { authorization: authHeader(config) },
    signal,
  });
  if (!response.ok || !response.body) {
    throw new Error(`eve session stream failed: HTTP ${response.status}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineAt = buffer.indexOf("\n");
      while (newlineAt !== -1) {
        const line = buffer.slice(0, newlineAt).trim();
        buffer = buffer.slice(newlineAt + 1);
        if (line) yield JSON.parse(line) as StreamEvent;
        newlineAt = buffer.indexOf("\n");
      }
    }
    const trailing = buffer.trim();
    if (trailing) yield JSON.parse(trailing) as StreamEvent;
  } finally {
    reader.releaseLock();
  }
}

/** Extracts the agent's final `{ final, iterations }` JSON block, if present. */
export function extractHumanizeResult(event: StreamEvent): HumanizeResult | null {
  const facts = (event as { facts?: unknown[] }).facts;
  if (!Array.isArray(facts)) return null;

  for (const fact of facts) {
    const data = (fact as { type?: string; data?: unknown }).data as
      | { kind?: string; value?: string }
      | undefined;
    if ((fact as { type?: string }).type !== "content.completed") continue;
    if (!data || data.kind !== "text" || typeof data.value !== "string") continue;

    const match = data.value.match(/```json\s*([\s\S]*?)```/);
    const jsonText = match ? match[1] : data.value;
    try {
      const parsed = JSON.parse(jsonText) as Partial<HumanizeResult>;
      if (typeof parsed.final === "string" && Array.isArray(parsed.iterations)) {
        return parsed as HumanizeResult;
      }
    } catch {
      // Not the final structured answer; keep scanning other facts.
    }
  }
  return null;
}
