import type { Note } from './notes.ts'

// JSON-RPC methods of the memory: name -> result (rpc.ts Methods). They are the human's own, never an agent's. kind
// absent: this host does not have the owner or the note.
export interface NotesMethods {
  // The live notes and those that may come back (gone), newest first. chars: what the live ones take of NOTES_CHARS.
  'notes.list': { notes: Note[]; chars: number }
  // kind refused: it does not fit, and the message lists the notes that take the place.
  'notes.put': { note: Note }
  'notes.forget': {}
  // Back as it was; the live one of its line goes.
  'notes.restore': {}
}
