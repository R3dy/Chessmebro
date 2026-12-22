import { NW, OW } from './numwords.js';

// Which game a phrase names.
export const REF_RE = new RegExp([
  `\\b(?:the\\s+|that\\s+|our\\s+|your\\s+)?(?:last|previous|prior)\\s+(?:game|time|round|match|outing)\\b`,
  `\\b(?:the\\s+)?game\\s+before(?:\\s+(?:last|that))?\\b`,
  `\\b${NW}\\s+games?\\s+ago\\b`,
  `\\bgame\\s+${NW}(?:'s)?(?![\\w])`,
  `\\b(?:our|your|the|that)\\s+${OW}\\s+game\\b(?!\\s+in\\s+a\\s+row)`,
  `\\b(?:earlier\\s+)?(?:this|tonight's|today's)\\s+game\\b`,
  `\\b(?:earlier\\s+)?(?:today|tonight)\\b`,
].join('|'), 'gi');
