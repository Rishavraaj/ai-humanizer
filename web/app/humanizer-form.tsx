"use client";

import { useRef, useState } from "react";

interface Progress {
  pass: number;
  score: number;
  matches: string[];
}

interface Result {
  final: string;
  iterations: Progress[];
}

type Status = "idle" | "running" | "done" | "error";

export default function HumanizerForm() {
  const [input, setInput] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [progress, setProgress] = useState<Progress[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!input.trim() || status === "running") return;

    setStatus("running");
    setProgress([]);
    setResult(null);
    setError(null);
    setCopied(false);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const response = await fetch("/api/humanize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: input }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? `Request failed: HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          boundary = buffer.indexOf("\n\n");

          const eventLine = chunk.split("\n").find((line) => line.startsWith("event: "));
          const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
          if (!eventLine || !dataLine) continue;

          const eventName = eventLine.slice("event: ".length);
          const data = JSON.parse(dataLine.slice("data: ".length));

          if (eventName === "progress") {
            setProgress((previous) => [...previous, data as Progress]);
          } else if (eventName === "result") {
            setResult(data as Result);
          } else if (eventName === "error") {
            throw new Error(data.message ?? "humanize failed");
          }
        }
      }

      setStatus("done");
    } catch (caught) {
      if (controller.signal.aborted) return;
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
      setStatus("error");
    }
  }

  function handleStop() {
    abortRef.current?.abort();
    setStatus("idle");
  }

  async function handleCopy() {
    if (!result) return;
    await navigator.clipboard.writeText(result.final);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  const latestScore = progress.length > 0 ? progress[progress.length - 1].score : null;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-12">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">AI Humanizer</h1>
        <p className="mt-1 text-sm text-neutral-400">
          Paste text below. It scores how AI-sounding it reads, then rewrites it on repeat
          until the score hits 0%.
        </p>
      </header>

      <form onSubmit={handleSubmit} className="flex flex-col gap-3">
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="Paste text to humanize..."
          rows={10}
          maxLength={20_000}
          disabled={status === "running"}
          className="w-full resize-y rounded-lg border border-neutral-800 bg-neutral-900 p-4 text-sm leading-relaxed text-neutral-100 outline-none placeholder:text-neutral-600 focus:border-neutral-600 disabled:opacity-60"
        />
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={status === "running" || !input.trim()}
            className="rounded-md bg-neutral-100 px-4 py-2 text-sm font-medium text-neutral-900 transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {status === "running" ? "Humanizing..." : "Humanize"}
          </button>
          {status === "running" && (
            <button
              type="button"
              onClick={handleStop}
              className="rounded-md border border-neutral-700 px-4 py-2 text-sm font-medium text-neutral-300 transition hover:bg-neutral-900"
            >
              Stop
            </button>
          )}
          <span className="text-xs text-neutral-500">{input.length} / 20,000</span>
        </div>
      </form>

      {error && (
        <p className="rounded-md border border-red-900 bg-red-950/50 px-4 py-3 text-sm text-red-300">
          {error}
        </p>
      )}

      {progress.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-neutral-400">Progress</h2>
          <ol className="flex flex-col gap-1.5">
            {progress.map((p) => (
              <li
                key={p.pass}
                className="flex items-center justify-between rounded-md border border-neutral-800 bg-neutral-900/60 px-3 py-2 text-sm"
              >
                <span className="text-neutral-400">
                  Pass {p.pass}
                  {p.matches.length > 0 && (
                    <span className="ml-2 text-neutral-600">{p.matches.join(", ")}</span>
                  )}
                </span>
                <span
                  className={
                    p.score === 0
                      ? "font-medium text-emerald-400"
                      : "font-medium text-amber-400"
                  }
                >
                  {p.score}% AI
                </span>
              </li>
            ))}
          </ol>
          {status === "running" && latestScore !== null && (
            <p className="text-xs text-neutral-500">Current score: {latestScore}% AI...</p>
          )}
        </section>
      )}

      {result && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-neutral-400">Result</h2>
            <button
              type="button"
              onClick={handleCopy}
              className="rounded-md border border-neutral-700 px-3 py-1.5 text-xs font-medium text-neutral-300 transition hover:bg-neutral-900"
            >
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="whitespace-pre-wrap rounded-lg border border-neutral-800 bg-neutral-900 p-4 text-sm leading-relaxed text-neutral-100">
            {result.final}
          </p>
        </section>
      )}
    </div>
  );
}
