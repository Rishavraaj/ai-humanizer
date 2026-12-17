import {
  createHumanizeSession,
  extractFinalText,
  streamHumanizeSession,
  type StreamEvent,
} from "@/lib/eve-client";

// No route-config exports here: with `cacheComponents: true` (next.config.ts),
// both `dynamic` and `runtime` segment configs are rejected at build time.
// This handler needs no caching (it's a POST) and the Node runtime is the
// default, so there's nothing to opt into.

const MAX_INPUT_LENGTH = 20_000;

function sseLine(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Pulls a `detect_ai` tool result out of one stream line, if present.
 * `call.settled` facts don't carry the tool name (only `call.requested`
 * does), so this keys off the output shape instead — safe as long as
 * detect_ai is the agent's only tool.
 */
function detectAiScore(event: StreamEvent): { score: number; matches: string[] } | null {
  const facts = (event as { facts?: unknown[] }).facts;
  if (!Array.isArray(facts)) return null;
  for (const fact of facts) {
    const f = fact as { type?: string; data?: { outcome?: string; output?: unknown } };
    if (f.type !== "call.settled" || f.data?.outcome !== "completed") continue;
    const output = f.data?.output as { score?: number; matches?: { id: string }[] } | undefined;
    if (typeof output?.score !== "number" || !Array.isArray(output.matches)) continue;
    return { score: output.score, matches: output.matches.map((m) => m.id) };
  }
  return null;
}

export async function POST(request: Request) {
  let text: string;
  try {
    const body = (await request.json()) as { text?: unknown };
    if (typeof body.text !== "string" || body.text.trim().length === 0) {
      return Response.json({ ok: false, error: "text is required" }, { status: 400 });
    }
    if (body.text.length > MAX_INPUT_LENGTH) {
      return Response.json(
        { ok: false, error: `text must be ${MAX_INPUT_LENGTH} characters or fewer` },
        { status: 400 },
      );
    }
    text = body.text;
  } catch {
    return Response.json({ ok: false, error: "invalid JSON body" }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const abortController = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) =>
        controller.enqueue(encoder.encode(sseLine(event, data)));

      try {
        const sessionId = await createHumanizeSession(text);
        send("session", { sessionId });

        const iterations: { pass: number; score: number; matches: string[] }[] = [];
        let finalText: string | null = null;

        for await (const event of streamHumanizeSession(sessionId, abortController.signal)) {
          const score = detectAiScore(event);
          if (score) {
            const iteration = { pass: iterations.length, ...score };
            iterations.push(iteration);
            send("progress", iteration);
            continue;
          }
          const replyText = extractFinalText(event);
          if (replyText !== null) finalText = replyText;
        }

        if (finalText !== null) {
          send("result", { final: finalText, iterations });
        } else {
          send("error", { message: "eve ended the session without a final answer" });
        }
        send("done", {});
      } catch (error) {
        send("error", { message: error instanceof Error ? error.message : "humanize failed" });
      } finally {
        controller.close();
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    },
  });
}
