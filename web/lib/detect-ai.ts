// Deterministic heuristic scorer for the 26 "Signs of AI writing" patterns
// (https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing), the same
// ruleset eve/agent/instructions.md asks the model to apply when rewriting.
//
// This runs entirely in Node, with no model call: scoring doesn't need an
// LLM, and keeping it here (rather than as a tool the eve agent calls) means
// the agent is never asked to retype the full document as a JSON tool-call
// argument just to have it scored. For a long document that retyping was
// slow enough to make the turn look hung, and risked the argument itself
// getting cut off mid-stream. eve now only ever gets one job per call:
// "rewrite this text," replying with plain text — see
// eve/agent/instructions.md and createRewriteSession in eve-client.ts.
//
// Each pattern contributes `weight * occurrences`. The total is normalized
// to "hits per 100 words" so the score doesn't collapse toward 0 on long
// text, then scaled and capped to 0-100. The scale factor (8) is a tuned
// constant, not a measured probability: it means roughly one strong tell
// every 100 words reads as a ~15-25% AI score, and a text dense with tells
// saturates toward 100.
const SCALE = 8;

interface Pattern {
  id: string;
  weight: number;
  test: (text: string) => number;
}

export interface DetectAiResult {
  score: number;
  matches: { id: string; count: number }[];
}

function countMatches(text: string, re: RegExp): number {
  return [...text.matchAll(re)].length;
}

function countPhrases(text: string, phrases: string[]): number {
  const lower = text.toLowerCase();
  let count = 0;
  for (const phrase of phrases) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(phrase, from);
      if (at === -1) break;
      count++;
      from = at + phrase.length;
    }
  }
  return count;
}

const OVERUSED_AI_WORDS = [
  "actually",
  "additionally",
  "align with",
  "bolstered",
  "crucial",
  "deep dive",
  "delve",
  "enduring",
  "enhance",
  "garner",
  "highlight",
  "interplay",
  "intricate",
  "intricacies",
  "landscape",
  "meticulous",
  "meticulously",
  "pivotal",
  "quietly",
  "robust",
  "showcase",
  "tapestry",
  "testament",
  "underscore",
  "vibrant",
];

const DEEP_SAYINGS = [
  "at its core",
  "the real question is",
  "what really matters",
  "fundamentally",
  "the deeper issue",
  "the heart of the matter",
  "is the language of",
  "is the currency of",
  "the architecture of",
];

const STAGED_RUNUPS = [
  "let's dive in",
  "let's dive into",
  "let's explore",
  "let's break this down",
  "here's what you need to know",
  "without further ado",
  "let's be honest",
  "real talk",
];

const ARGUING_WITH_NO_ONE = [
  "to be clear",
  "don't get me wrong",
  "this is not to say",
  "a tempting approach would be",
  "one might be tempted to",
  "an obvious approach would be",
  "it would be easy to just",
  "i'm not saying",
];

const STACKED_QUALIFIERS = [
  "to be fair",
  "it's also possible",
  "could potentially",
  "might arguably",
  "in some cases it may",
  "this is an inference",
];

const INFLATED_SIGNIFICANCE = [
  "stands as a testament",
  "a pivotal moment",
  "a crucial moment",
  "plays a key role",
  "underscores its importance",
  "enduring legacy",
  "lasting legacy",
  "setting the stage for",
  "evolving landscape",
  "indelible mark",
  "continues to thrive",
  "the future looks bright",
  "exciting times ahead",
  "a step in the right direction",
];

const VAGUE_CONNECTION = [
  "associated with",
  "in association with",
  "connected to",
  "in connection with",
  "linked to",
  "tied to",
];

const ING_RIDERS = [
  "highlighting",
  "underscoring",
  "emphasizing",
  "symbolizing",
  "contributing to",
  "cultivating",
  "fostering",
  "encompassing",
  "showcasing",
];

const SALES_LANGUAGE = [
  "nestled",
  "breathtaking",
  "renowned",
  "must-visit",
  "stunning",
  "rich cultural heritage",
  "natural beauty",
  "in the heart of",
  "diverse array",
  "groundbreaking",
];

const BORROWED_AUTHORITY = [
  "experts believe",
  "experts argue",
  "observers have cited",
  "industry reports",
  "some critics",
  "active social media presence",
];

const AVOIDING_IS_ARE_HAS = [
  "serves as",
  "stands as",
  "functions as",
  "operates as",
  "boasts",
  "offers a",
  "maintains a",
  "refers to",
];

const CHATBOT_RESIDUE = [
  "i hope this helps",
  "of course!",
  "certainly!",
  "great question!",
  "you're absolutely right",
  "would you like",
  "want me to",
  "should i continue",
  "let me know if",
  "here is a",
];

const KNOWLEDGE_LIMIT_DISCLAIMERS = [
  "as of my last update",
  "up to my last training update",
  "while specific details are limited",
  "based on available information",
  "not publicly available",
  "not widely documented",
  "it is believed that",
  "maintains a low profile",
];

const WRITING_ABOUT_THE_DOCUMENT = [
  "was added to replace",
  "generated from",
  "compiled from",
  "the table below compares",
  "this section is organized by",
];

const PATTERNS: Pattern[] = [
  {
    id: "not_x_but_y",
    weight: 5,
    test: (t) =>
      countMatches(
        t,
        /\bnot\s+(?:just\s+|only\s+|merely\s+)?[^.,;!?]{1,80}?,?\s*(?:but|it'?s)\b/gi,
      ),
  },
  {
    id: "one_line_closer",
    weight: 4,
    test: (t) =>
      countPhrases(t, [
        "that is the real win",
        "that's the real win",
        "that distinction matters",
        "read that again",
        "let that sink in",
        "the message was clear",
        "it was a lesson in",
      ]),
  },
  { id: "deep_saying", weight: 3, test: (t) => countPhrases(t, DEEP_SAYINGS) },
  { id: "staged_runup", weight: 4, test: (t) => countPhrases(t, STAGED_RUNUPS) },
  {
    id: "arguing_with_no_one",
    weight: 3,
    test: (t) => countPhrases(t, ARGUING_WITH_NO_ONE),
  },
  {
    id: "forced_triad",
    weight: 2,
    // Three comma/and-joined short items in a row, a shape AI prose overuses.
    test: (t) => countMatches(t, /\b(\w+),\s*(\w+),?\s+and\s+(\w+)\b/g),
  },
  {
    id: "em_dash",
    weight: 3,
    test: (t) => countMatches(t, /[–—]|--/g),
  },
  {
    id: "stacked_qualifier",
    weight: 2,
    test: (t) => countPhrases(t, STACKED_QUALIFIERS),
  },
  {
    id: "overused_ai_word",
    weight: 2,
    test: (t) => countPhrases(t, OVERUSED_AI_WORDS),
  },
  {
    id: "inflated_significance",
    weight: 4,
    test: (t) => countPhrases(t, INFLATED_SIGNIFICANCE),
  },
  {
    id: "vague_connection",
    weight: 1,
    test: (t) => countPhrases(t, VAGUE_CONNECTION),
  },
  { id: "ing_rider", weight: 2, test: (t) => countPhrases(t, ING_RIDERS) },
  {
    id: "sales_language",
    weight: 3,
    test: (t) => countPhrases(t, SALES_LANGUAGE),
  },
  {
    id: "borrowed_authority",
    weight: 3,
    test: (t) => countPhrases(t, BORROWED_AUTHORITY),
  },
  {
    id: "avoiding_is_are_has",
    weight: 1,
    test: (t) => countPhrases(t, AVOIDING_IS_ARE_HAS),
  },
  {
    id: "bold_decoration",
    weight: 2,
    test: (t) => countMatches(t, /\*\*[^*\n]+\*\*\s*:/g),
  },
  {
    id: "curly_quotes",
    weight: 1,
    test: (t) => countMatches(t, /[“”]/g),
  },
  {
    id: "chatbot_residue",
    weight: 5,
    test: (t) => countPhrases(t, CHATBOT_RESIDUE),
  },
  {
    id: "knowledge_limit_disclaimer",
    weight: 3,
    test: (t) => countPhrases(t, KNOWLEDGE_LIMIT_DISCLAIMERS),
  },
  {
    id: "writing_about_the_document",
    weight: 2,
    test: (t) => countPhrases(t, WRITING_ABOUT_THE_DOCUMENT),
  },
];

export function detectAi(text: string): DetectAiResult {
  const wordCount = Math.max(1, text.trim().split(/\s+/).length);
  const matches: { id: string; count: number }[] = [];
  let weightedHits = 0;

  for (const pattern of PATTERNS) {
    const count = pattern.test(text);
    if (count > 0) {
      matches.push({ id: pattern.id, count });
      weightedHits += pattern.weight * count;
    }
  }

  const hitsPer100Words = (weightedHits / wordCount) * 100;
  const score = Math.min(100, Math.round(hitsPer100Words * SCALE));

  matches.sort((a, b) => b.count - a.count);
  return { score, matches };
}
