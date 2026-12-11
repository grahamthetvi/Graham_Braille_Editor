/**
 * Patterns for the editor's fenced blocks (`:::graphic`, `:::chart`, `:::table`, `:::jumbo`) and math.
 *
 * Fences accept Windows line endings (`\r\n`) as well as `\n`: a document opened from a file saved on
 * Windows keeps `\r\n` in the editor, and every block inserted afterwards then uses `\r\n` too.
 * Without this the preview translated the graphic's dots as ordinary words.
 */

/**
 * Math and fenced blocks, with capture groups:
 * 2 block math, 4 inline math, 5/6 chart (whole/body), 7/8 graphic, 9/10/11 table (whole/params/body),
 * 12/13/14 jumbo (whole/params/body).
 */
export function documentChunkRegex(): RegExp {
  return /(\$\$(.*?)\$\$)|(\\\((.*?)\\\))|(:::chart\r?\n([\s\S]*?)\r?\n:::)|(:::graphic\r?\n([\s\S]*?)\r?\n:::)|(:::table([^\r\n]*)\r?\n([\s\S]*?)\r?\n:::)|(:::jumbo([^\r\n]*)\r?\n([\s\S]*?)\r?\n:::)/gs;
}

/** Math and fenced blocks with groups 2/4 math, 5 chart, 6 graphic, 7 table, 8 jumbo (whole blocks). */
export function mathOnlyRegex(): RegExp {
  return /(\$\$(.*?)\$\$)|(\\\((.*?)\\\))|(:::chart\r?\n[\s\S]*?\r?\n:::)|(:::graphic\r?\n[\s\S]*?\r?\n:::)|(:::table[^\r\n]*\r?\n[\s\S]*?\r?\n:::)|(:::jumbo[^\r\n]*\r?\n[\s\S]*?\r?\n:::)/gs;
}

/** Lines of a fence body, without any Windows `\r` left at their ends. */
export function fenceBodyLines(body: string): string[] {
  return body.split(/\r?\n/);
}
