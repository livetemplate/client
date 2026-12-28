/**
 * Joins the parts of a long message. Core writes a message of more than 16 KB in
 * parts (internal/send/parts.go): "+" starts a part with more behind it, and "=" the
 * last one. Each other text is a message in one piece. Each socket needs its own
 * Parts, because a part that was open when a socket closed never gets its end.
 */
export class Parts {
  private open: string[] = [];

  /** The message that is complete with this text, or undefined. */
  take(text: string): string | undefined {
    const mark = text[0];
    if (mark !== "+" && mark !== "=") return text;
    this.open.push(text.slice(1));
    if (mark === "+") return undefined;
    const message = this.open.join("");
    this.open = [];
    return message;
  }
}
