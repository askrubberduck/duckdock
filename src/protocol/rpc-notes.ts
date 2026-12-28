import type { Note } from './notes.ts'
import type { MessageHit } from './session.ts'

// JSON-RPC methods of the memory: name -> result (rpc.ts Methods). The agent_ ones are the MCP server's, token the
// chat's own: they reach the memory of the automation that started the chat, and no order. The rest are the human's. kind
// absent: this host does not have the owner or the note.
export interface NotesMethods {
  // The live notes and those that may come back (gone), newest first. chars: what the live ones take of NOTES_CHARS.
  'notes.list': { notes: Note[]; chars: number }
  // kind refused: it does not fit, and the message lists the notes that take the place.
  'notes.put': { note: Note }
  'notes.forget': {}
  // Back as it was; the live one of its line goes.
  'notes.restore': {}
  'notes.agent_save': { id: number }
  'notes.agent_forget': {}
  // Messages of the automation's own chats, the best first; title: the chat's.
  'notes.agent_find': { hits: (Pick<MessageHit, 'ts' | 'role' | 'snippet'> & { title: string })[]; total: number }
}
