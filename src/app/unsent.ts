// A field's text once its send landed: what was sent goes, what was typed meanwhile stays.
export const unsent = (sent: string) => (now: string) =>
  now.startsWith(sent) ? now.slice(sent.length).trimStart() : now
