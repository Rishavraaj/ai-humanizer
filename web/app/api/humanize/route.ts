import { detectAi } from "@/lib/detect-ai";
import { rewriteOnce } from "@/lib/eve-client";

// No route-config exports here: with `cacheComponents: true` (next.config.ts),
// both `dynamic` and `runtime` segment configs are rejected at build time.
// This handler needs no caching (it's a POST) and the Node runtime is the
// default, so there's nothing to opt into.

const MAX_INPUT_LENGTH = 20_000;
const MAX_PASSES = 6;

function sseLine(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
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
        const iterations: { pass: number; score: number; matches: string[] }[] = [];
        let current = text;
        let bestScore = Infinity;
        let best = current;

        for (let pass = 0; pass <= MAX_PASSES; pass++) {
          const { score, matches } = detectAi(current);
          const matchIds = matches.map((m) => m.id);
          iterations.push({ pass, score, matches: matchIds });
          send("progress", { pass, score, matches: matchIds });

          if (score < bestScore) {
            bestScore = score;
            best = current;
          }
          if (score === 0) break;

          // Plateaued: the last two passes didn't lower the score, so another
          // rewrite would just shuffle words. Stop and keep the best version.
          if (pass > 0 && iterations[pass].score >= iterations[pass - 1].score) break;
          if (pass === MAX_PASSES) break;

          current = await rewriteOnce(current, abortController.signal);
        }

        send("result", { final: best, iterations });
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
