// Issue #89: a model sometimes writes a draft, judges it ("That's awkward wording.") and writes it again ("Let me craft
// better, 12 words or fewer, anchored to fact: ..."), all as reply text. Those notes about the writing itself are never
// spoken. selfTalk(sentence) -> { text, meta, restart }:
//   meta: the sentence is about the writing (wording, length, drafts, the prompt), not the game; it is dropped.
//   restart: the sentence opens with a revision label ("Final:", "Take two:"); the label is removed and what follows
//            replaces anything said before it.
//   text: the sentence to speak (a line wrapped whole in quotes loses them).
const META = [
  /^don['’]t open with move[?!.]?$/i,
  /\b(?:wording|phrasing|rephras\w*|reword\w*)\b/i,
  /\b(?:let me|let's|i'll|i will|i should|i need to|need to)\s+(?:craft|try (?:again|that again|once more)|rephrase|reword|rewrite|redo|revise|tighten|trim|shorten|cut (?:it|that|this) down|fix (?:that|this)|write (?:it|that|a better|something))\b/i,
  /\b\d+ words?\b|\bwords? or (?:fewer|less)\b|\bword (?:count|budget|limit|ceiling)\b|\b(?:over|under|within) (?:the )?(?:word )?budget\b/i,
  /\b(?:awkward|clunky|wordy|stilted|long-winded)\s+(?:wording|phrasing|line|sentence|version)\b/i,
  /\b(?:better|cleaner|tighter|shorter|punchier)\s+(?:wording|phrasing|sentence|version|draft)\b/i,
  /\b(?:first|second|rough|final|new)\s+(?:draft|attempt at (?:the|this) line)\b|\b(?:final|revised) (?:answer|version)\b/i,
  /\banchored to (?:a )?(?:the )?facts?\b|\b(?:facts|significance) block\b|\bthe prompt\b|\bin character\b/i,
];
// A hyphen can introduce quoted speech (Final-“My turn.”) or separate words with space, but can also join a compound (Better-developed).
const RESTART = /^(?:final(?: line| version| answer)?|revised(?: line| version)?|revision|better|take two|try again|again|rewrite|redo)(?:\s*[:—–]|\s+-|-(?=[\s"“]|$))\s*/i;

function unquote(text) {
  const q = /^["“]([^"“”]+)["”]([.!?…]?)$/.exec(text);
  if (!q) return text;
  const inner = q[1].trim();
  return inner + (/[.!?…]$/.test(inner) ? '' : q[2]);
}

export function selfTalk(sentence) {
  let text = unquote(String(sentence).trim());
  const label = RESTART.exec(text);
  if (label) text = unquote(text.slice(label[0].length).trim());
  const meta = META.some((re) => re.test(text));
  return { text: meta ? '' : text, meta, restart: !!label };
}
