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
// eve/agent/instructions.md and rewriteOnce in eve-client.ts.
//
// Accuracy notes (what changed from a naive "count every regex hit" pass,
// and why — see the source essay's "When not to act" section):
//
// - The source material itself flags several patterns as "weak alone": one
//   em dash, one hyphenated compound, one instance of passive voice, one
//   curly quote, or one three-item list proves nothing on its own, and
//   counting it the same as a repeated pattern produced false positives on
//   ordinary human prose (a single Oxford-comma triad, one smart-quote from
//   a word processor). Those patterns now need >= WEAK_ALONE_MIN_COUNT
//   occurrences before they contribute anything at all.
// - Repetition no longer scales linearly. A synthetic or degenerate text
//   that repeats one tell 50 times isn't 50x more "AI-sounding" than one
//   that has it twice; each pattern's contribution grows with the square
//   root of its occurrence count, so density still matters but doesn't
//   saturate the score on repetition alone.
const WEAK_ALONE_MIN_COUNT = 2;

interface Pattern {
  id: string;
  weight: number;
  /** Occurrences below this don't count at all (see "weak alone" above). */
  minCount?: number;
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

function countDecorativeHeadings(text: string): number {
  const headingLines = text.match(/^#{1,6}\s+.+$/gm) ?? [];
  let hits = 0;
  for (const line of headingLines) {
    const titleCased =
      /^#{1,6}\s+(?:[A-Z][a-zA-Z'.]*|[Aa]nd|[Oo]f|[Tt]he|[Ii]n|[Oo]n|[Tt]o)(?:\s+(?:[A-Z][a-zA-Z'.]*|and|of|the|in|on|to)){2,}\s*$/.test(
        line,
      );
    const hasEmoji = /\p{Extended_Pictographic}/u.test(line);
    const hasArrow = /[→➜➔]/.test(line);
    if (titleCased || hasEmoji || hasArrow) hits++;
  }
  // A horizontal rule between every section is the same tell at paragraph
  // scale; count it only when it recurs, not for one stray "---".
  const rules = countMatches(text, /^\s*(?:---+|\*\*\*+|___+)\s*$/gm);
  if (rules >= 2) hits += rules;
  return hits;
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
  "cultivating",
  "fostering",
  "encompassing",
  "showcasing",
  // "contributing to" was here but is too generic a phrase on its own
  // ("understanding of what is contributing to her anxiety" is ordinary
  // writing, not a decorative rider) to mean anything as a bare match.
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
    // The emphasis marker (just/only/merely) is what separates the
    // inflationary tell ("not just a tool, but a game-changer") from
    // ordinary coordination ("not to jump in with solutions, but to let
    // clients tell their stories") — making it optional matched the latter
    // too. The second alternative catches the explicit repeated-contrast
    // form even without a marker, since the repetition itself is the tell
    // ("it's not X, it's Y").
    test: (t) =>
      countMatches(
        t,
        /\bnot\s+(?:just|only|merely)\s+[^.,;!?]{1,80}?,?\s*(?:but|it'?s|it\s+is)\b/gi,
      ) + countMatches(t, /\bit'?s\s+not\s+[^.,;!?]{1,60}?,\s*it'?s\s+[^.,;!?]{1,60}\b/gi),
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
  // Deliberately not scored (and removed after shipping them): repeated
  // sentence openings, forced triads, and passive voice. All three turned
  // out to fire constantly on genuinely human, well-written formal text —
  // a clinical case report scored at length showed 10 "forced triads" that
  // were just ordinary three-item enumerations ("thoughts, feelings and
  // responses"), 20 passive-voice hits expected in that register ("was
  // used", "was encouraged"), and 3 "repeated openings" that were just
  // normal topic continuity ("The client...", "The client...", "She...").
  // Telling a genuine rhetorical triad or an AI's default passive voice
  // apart from ordinary formal writing needs semantic judgment a regex
  // can't make; counting them only punished legitimate long-form writing.
  {
    id: "em_dash",
    weight: 3,
    minCount: WEAK_ALONE_MIN_COUNT,
    // A single aside normally spends two dashes ("the fix — in three files —
    // shipped Friday"), which is one rhetorical use, not two. Counting raw
    // dash characters flagged that single aside as "a text full of them" at
    // minCount 2. Round the raw count up to the nearest construction instead
    // (2 dashes -> 1, 4 -> 2) so one aside stays below the threshold and
    // repeated asides still clear it.
    test: (t) => Math.ceil(countMatches(t, /[–—]|--/g) / 2),
  },
  {
    id: "stacked_qualifier",
    weight: 2,
    minCount: WEAK_ALONE_MIN_COUNT,
    test: (t) => countPhrases(t, STACKED_QUALIFIERS),
  },
  {
    id: "hyphenated_pair_after_noun",
    weight: 2,
    minCount: WEAK_ALONE_MIN_COUNT,
    // #10: compound modifier kept hyphenated even after the noun it
    // describes ("the report is high-quality") instead of dropped ("is
    // high quality").
    test: (t) => countMatches(t, /\b(?:is|are|was|were|remains?|seems?)\s+[a-z]+-[a-z]+\b/gi),
  },
  {
    id: "overused_ai_word",
    weight: 2,
    minCount: WEAK_ALONE_MIN_COUNT,
    // The source material notes models use these "especially in groups" —
    // a single formal-register word like "interplay" or "enhance" in an
    // academic or clinical document is normal vocabulary, not a tell.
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
    minCount: WEAK_ALONE_MIN_COUNT,
    test: (t) => countPhrases(t, VAGUE_CONNECTION),
  },
  {
    id: "ing_rider",
    weight: 2,
    minCount: WEAK_ALONE_MIN_COUNT,
    test: (t) => countPhrases(t, ING_RIDERS),
  },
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
    minCount: WEAK_ALONE_MIN_COUNT,
    test: (t) => countPhrases(t, AVOIDING_IS_ARE_HAS),
  },
  {
    id: "bold_decoration",
    weight: 2,
    test: (t) => countMatches(t, /\*\*[^*\n]+\*\*\s*:/g),
  },
  {
    id: "decorative_heading",
    weight: 2,
    // #20: Title Case / emoji / arrow headings, or a horizontal rule
    // recurring between sections.
    test: countDecorativeHeadings,
  },
  {
    id: "curly_quotes",
    weight: 1,
    minCount: WEAK_ALONE_MIN_COUNT,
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

// Tuned so one strong, isolated tell (e.g. a single chatbot-residue phrase)
// in ~50 words reads as a clear but non-saturating score, and a text with
// several distinct tells reaches the 70-100 range. Not a measured
// probability — see the file header for the scoring shape this scales.
const SCALE = 11;

export function detectAi(text: string): DetectAiResult {
  const wordCount = Math.max(1, text.trim().split(/\s+/).length);
  const matches: { id: string; count: number }[] = [];
  let weightedHits = 0;

  for (const pattern of PATTERNS) {
    const count = pattern.test(text);
    if (count > 0 && count >= (pattern.minCount ?? 1)) {
      matches.push({ id: pattern.id, count });
      weightedHits += pattern.weight * Math.sqrt(count);
    }
  }

  const hitsPer100Words = (weightedHits / wordCount) * 100;
  const score = Math.min(100, Math.round(hitsPer100Words * SCALE));

  matches.sort((a, b) => b.count - a.count);
  return { score, matches };
}
