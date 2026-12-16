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
const RESTART = /^(?:final(?: line| version| answer)?|revised(?: line| version)?|revision|better|take two|try again|again|rewrite|redo)\s*[:—–-]\s*/i;

export function selfTalk(sentence) {
  let text = String(sentence).trim();
  let restart = false;
  const m = RESTART.exec(text);
  if (m) { text = text.slice(m[0].length).trim(); restart = true; }
  if (META.some((re) => re.test(text))) return { text: '', meta: true, restart };
  const q = /^["“](.+)["”]([.!?…]?)$/.exec(text);
  if (q && !/["“”]/.test(q[1])) text = q[1] + (/[.!?…]$/.test(q[1]) ? '' : q[2]);
  return { text, meta: false, restart };
}
