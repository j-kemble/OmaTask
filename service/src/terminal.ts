/**
 * Board text comes from several people and agents. On a terminal, its control characters would be
 * commands (move the cursor, set the title), so they are shown as a replacement character instead.
 * Only for output a person reads: pipes and files get the text as it is.
 */
export function forTerminal(text: string): string {
  // Everything but tab and newline from C0, then DEL and C1.
  return text.replace(/\r\n/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "\ufffd");
}

/** The same for JSON, which keeps its meaning: C0 is escaped in it already, DEL and C1 are not. */
export function jsonForTerminal(json: string): string {
  return json.replace(
    /[\x7f-\x9f]/g,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}
