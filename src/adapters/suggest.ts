// The prompt of a paid next-message suggestion (AdapterStart.suggest): codex's thread/sample, opencode's /generate.
export const SUGGEST =
  "Write the human's most likely next message to you, in their words and language, at most 12 words. If nothing is likely, answer with nothing."

// The answer as a suggestion: its first line, trimmed; empty: none.
export const suggestionOf = (text: string | null | undefined) => (text ?? '').trim().split('\n')[0]!.trim()
