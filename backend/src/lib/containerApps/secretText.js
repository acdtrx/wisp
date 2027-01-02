/**
 * Masking known secret values in text an app wrote (docs/specs/CUSTOM-APPS.md, Live
 * reload): the values are looked for as they are, so a value the app changed before it
 * printed it (hashed, cut short, in another encoding) is not found.
 */

/**
 * The shortest value masked. A shorter one is a word or a number the text needs
 * ("samba", "8080"), and masking it inside other words would leave nothing to read.
 */
const SECRET_MIN_LENGTH = 6;

/** The strings of `value` that are not the same strings in `masked`, its copy as answers show it. */
export function maskedOutStrings(value, masked) {
  if (typeof value === 'string') return value === masked ? [] : [value];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, inner]) => maskedOutStrings(inner, masked?.[key]));
}

/** A secret file's content as text can quote it: whole, or any one of its lines. */
export function fileSecrets(content) {
  return [content, ...content.split('\n')];
}

/** `text` with every one of `secrets` in it replaced, as it is or as a JSON log line escapes it. */
export function maskSecrets(text, secrets) {
  const values = new Set();
  for (const secret of secrets) {
    const value = secret.trim();
    if (value.length < SECRET_MIN_LENGTH) continue;
    values.add(value);
    values.add(JSON.stringify(value).slice(1, -1));
  }
  if (values.size === 0) return text;
  // The longest first: a value that holds another is masked whole.
  const longestFirst = [...values].sort((a, b) => b.length - a.length);
  return text.replace(new RegExp(longestFirst.map((v) => RegExp.escape(v)).join('|'), 'g'), '<secret>');
}
