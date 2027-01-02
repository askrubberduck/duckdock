// A line redrawn by \r (a progress bar) as it shows last. hostd's live output, the install log and both frontends read
// it here. Free of node and zod.

// The \r before a line's \n belongs to the line's end: it redraws nothing.
export const lastState = (line: string) => line.split('\r').findLast(Boolean) ?? ''
export const lastStates = (text: string) => text.split('\n').map(lastState).join('\n')
