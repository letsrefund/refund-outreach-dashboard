const POSITIVE_KEYWORDS = [
  // English
  'interested', "let's talk", 'sounds good', 'love to', 'would like',
  'set up a call', 'schedule', 'meeting', 'demo', 'tell me more',
  'great', 'perfect', 'absolutely', 'happy to', 'looking forward',
  // German (DACH market)
  'einverstanden', 'interesse', 'gerne', 'termin', 'klingt gut',
  'sprechen', 'telefonat', 'freue mich', 'super', 'passt',
  'vereinbaren', 'austausch'
];

const NEGATIVE_KEYWORDS = [
  // English
  'not interested', 'no thanks', 'unsubscribe', 'stop emailing',
  'remove me', "don't contact", 'no need', 'not relevant',
  'wrong person', 'opt out', 'no longer',
  // German
  'nicht interessiert', 'kein interesse', 'abmelden', 'bitte nicht',
  'falsche person', 'nicht zuständig', 'kein bedarf', 'keine zeit',
  'austragen', 'entfernen'
];

function classifyReply(text) {
  if (!text) return { sentiment: 'unknown', keywords: [] };

  const lower = text.toLowerCase();
  const matchedPositive = POSITIVE_KEYWORDS.filter(kw => lower.includes(kw));
  const matchedNegative = NEGATIVE_KEYWORDS.filter(kw => lower.includes(kw));

  if (matchedNegative.length > matchedPositive.length) {
    return { sentiment: 'negative', keywords: matchedNegative };
  }
  if (matchedPositive.length > matchedNegative.length) {
    return { sentiment: 'positive', keywords: matchedPositive };
  }
  if (matchedPositive.length > 0) {
    return { sentiment: 'neutral', keywords: [...matchedPositive, ...matchedNegative] };
  }
  return { sentiment: 'unknown', keywords: [] };
}

module.exports = { classifyReply, POSITIVE_KEYWORDS, NEGATIVE_KEYWORDS };
