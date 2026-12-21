// Control, format (bidirectional overrides, zero-width) and line/paragraph separator characters, plus
// characters that look blank but aren't a plain space: other space separators (no-break, ideographic,
// …) and the Hangul fillers and Braille blank
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]|[^\P{Zs} ]/u;

export function hasHiddenCharacters(text: string): boolean {
    return HIDDEN_CHARACTERS.test(text);
}

/**
 * Text from outside main, made safe to show in a native dialog: the hidden characters above are
 * dropped so that it reads as what it is, and it is cut to `maxLength` characters.
 */
export function displayableText(text: string, maxLength: number): string {
    const visible = Array.from(text.replace(new RegExp(HIDDEN_CHARACTERS.source, "gu"), ""));
    return visible.length > maxLength
        ? `${visible.slice(0, maxLength).join("")}…`
        : visible.join("");
}
