const EMAIL_LIKE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;

/** Removes everything in a DQL string that can carry customer values or free text:
 * `//` and `--` line comments, `/* ... *\/` block comments, and the CONTENT of single- or
 * double-quoted string literals (replaced by a numbered placeholder so the pipeline
 * structure stays readable). Backslash escapes and doubled quotes inside a literal are
 * honoured; an unterminated literal or block comment swallows the rest of the text (the
 * safe direction). Backtick-quoted identifiers are field names, not values, and are kept.
 * Any remaining email-like token is masked as defence in depth. Commands, functions,
 * field names and relative-time literals (now()-7d) survive. */
export function redactDqlForAssist(dql: string): string {
  let output = "";
  let index = 0;
  let literal = 0;
  while (index < dql.length) {
    const character = dql[index];
    const next = dql[index + 1];
    if ((character === "/" && next === "/") || (character === "-" && next === "-")) {
      while (index < dql.length && dql[index] !== "\n") index += 1;
      continue;
    }
    if (character === "/" && next === "*") {
      const end = dql.indexOf("*/", index + 2);
      index = end === -1 ? dql.length : end + 2;
      output += " ";
      continue;
    }
    if (character !== '"' && character !== "'") {
      output += character;
      index += 1;
      continue;
    }
    const quote = character;
    literal += 1;
    output += `${quote}<redacted-literal-${literal}>${quote}`;
    index += 1;
    while (index < dql.length) {
      if (dql[index] === "\\") {
        index += 2;
        continue;
      }
      if (dql[index] === quote && dql[index + 1] === quote) {
        index += 2;
        continue;
      }
      if (dql[index] === quote) {
        index += 1;
        break;
      }
      index += 1;
    }
  }
  return output
    .replace(EMAIL_LIKE, "<redacted-email>")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim().length > 0)
    .join("\n")
    .trim();
}
export function containsEmail(text: string): boolean {
  EMAIL_LIKE.lastIndex = 0;
  return EMAIL_LIKE.test(text);
}
