// Shared wording only. Board verification decides whether the observation
// is true, independently of the pawn offer in the preceding clause.
export const noDefender = /\b(?:with\s+)?(?:zero|no)\s+(?:backup|support|protection|defenders?|guards?)\b|\b(?:undefended|unprotected|unguarded)\b/gi;
export const hanging = /\b(?:(?:is|are|'s|was|were|left|stays|remains)\s+(?:now\s+|still\s+|just\s+|completely\s+)*(hanging|en\s+prise)|(?:(?:still|now|just|simply|already)\s+)*(hangs|hang)(?!\s+(?:on|in|around|out|back|together|tough|over|onto|by)\b))\b/gi;

// Anchor the observation to the subject's predicate. A later adjective
// inside a condition ("d4 if undefended") cannot introduce a new subject.
const exposure = new RegExp(`^(?:${hanging.source}|(?:sits|stands|lies|goes|stays|remains|looks|seems|is|was) (?:[a-z]+ly )*(?:${noDefender.source}))`, 'i');

export function exposurePredicate(predicate) {
  return exposure.test(predicate)
    || /^(?:lacks|needs) (?:a |more )?(?:defenders?|defending|protection|support|guards?)\b/.test(predicate)
    || /^keeps hanging\b/.test(predicate);
}
