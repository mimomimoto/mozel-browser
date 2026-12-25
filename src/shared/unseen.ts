// Characters a person does not see in a text: they draw nothing, or turn its reading order round. Words can be carried in
// them past whoever reads the text to whatever is given it (a shell, an agent): tags and variation selectors spell out
// whole sentences. Written as escapes only. Pure.

/**
 * Control characters but tab and the ends of lines, marks that turn the order round, letters and spaces without a
 * shape, tags, variation selectors. The one that makes a character an emoji (U+FE0F) belongs after such a character,
 * once.
 */
// eslint-disable-next-line no-control-regex, no-misleading-character-class -- each stands for itself here, joined to nothing
const UNSEEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\uFFF9-\uFFFB]|\u034F|[\u180B-\u180D\u180F\uFE00-\uFE0E]|(?<!\p{Emoji})\uFE0F|[\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]/gu;

/** The first such character's code point; null when all of the text can be seen. */
export function firstUnseen(text: string): number | null {
  const found = text.match(UNSEEN)?.[0];
  return found === undefined ? null : found.codePointAt(0)!;
}

/** The text without them. */
export const withoutUnseen = (text: string): string => text.replace(UNSEEN, '');
