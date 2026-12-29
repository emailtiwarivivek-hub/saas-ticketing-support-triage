export const REMOVED_SECRET = "[removed: looked like a password or code]";
const REMOVED_CARD = "[removed: card number]";

// After "password is", these are not passwords.
const ORDINARY = new Set(`about accepted already also always asked because being blank blocked broken changed compromised correct different disabled
  empty enabled expired expiring exposed failing fine forgotten from going gone good incorrect invalid just known leaked locked long lost mine missing needed never
  okay only outdated public really rejected required reset right same saved short shown simply still stored stuck supposed temporary that there this unknown used
  very visible weak what when where which will with working wrong your`.split(/\s+/));
const word = (s: string) => s.toLowerCase().replace(/^\W+|\W+$/g, "");

const PASSWORD = /\b(pass(?:word|code|phrase)|pwd)\b(\s*(?:is|was)?\s*[:=]\s*|\s+(?:is|was)\s+)(\S{4,})/gi;
const PASSWORD_AFTER = /\b(password|pwd)(\s+)((?=\S*\d)(?=\S*[a-z])\S{6,})/gi;
const CODE = /\b((?:verification|security|login|log-?in|sign-?in|one[- ]time|2fa|mfa|authenticator|authentication|sms|access|recovery)\s+(?:pass)?(?:code|pin)|otp|totp|pin)\b(\s*(?:is|was)?\s*[:=]?\s*)\d(?:[ -]?\d){3,7}\b/gi;
const CODE_BEFORE = /\b\d{3}[ -]?\d{3,5}(?=\s+(?:is|was) (?:my|the|your)\s+(?:[\w-]+\s+){0,2}(?:code|otp|pin)\b)/gi;
const CARD = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/g;

/** Takes out what must never be stored or shown to the model: passwords, one-time codes and card numbers. Finds the usual ways to write them, not every way. */
export function maskSecrets(text: string): string {
  return text
    .replace(CARD, (found) => isCard(found.replace(/\D/g, "")) ? REMOVED_CARD : found)
    .replace(PASSWORD, (all, name, is, value: string) => ORDINARY.has(word(value)) || value.startsWith("[removed") ? all : `${name}${is}${REMOVED_SECRET}`)
    .replace(PASSWORD_AFTER, (_, name, space) => `${name}${space}${REMOVED_SECRET}`)
    .replace(CODE, (_, name, is) => `${name}${is}${REMOVED_SECRET}`)
    .replace(CODE_BEFORE, REMOVED_SECRET);
}

/** The check digit that every card number has, so that order and phone numbers stay. */
function isCard(digits: string): boolean {
  let sum = 0;
  for (const [i, d] of [...digits].reverse().entries()) sum += i % 2 ? (Number(d) * 2 > 9 ? Number(d) * 2 - 9 : Number(d) * 2) : Number(d);
  return sum % 10 === 0 && /^[2-6]/.test(digits);
}
