export const QUESTION = "Did this solve your problem?";

/** Exactly what one customer receives, before the answer link. The teammate's words are not changed. */
export const fixMessage = (name: string, note: string) =>
  `Hi${name.includes("@") ? "" : ` ${name}`},\n\nThe problem you reported is fixed.\n\n${note.trim()}\n\n${QUESTION}`;
