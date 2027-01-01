// JSON-RPC methods of the board domain: name -> result (rpc/rpc.ts Methods).
import type { BoardChat, Channel, Post } from '../board.ts'

export interface BoardMethods {
  // The hub's relay of a post another member of origin wrote (hostd/hub/feed.ts), from its joined connection in its epoch:
  // stored in this host's project of origin under its id (again: its hidden alone), its tags read here, its wakes by
  // the board's rules. host: the writer, as the hub names it. chat: a hatch's or gone's chat (feed_read's list).
  'board.relay': {}
  // The project board. post: an agent's (its token), say: the human's (a project; never an agent's method, so no agent
  // posts as the human); parent a post of the same project; refused past MAX_MESSAGE. read: the caller's project's posts by others since its cursor (or since), and its live chats; a line's reviewer reads only between its calls, only its ticket's posts; at most
  // BOARD_PAGE and a size an agent's client takes whole (more: which posts it left out), hidden ones left out; moves the
  // cursor. A chat's first read takes the newest posts, a later one the oldest unread. list: the human's page, newest first, hidden ones too, before a
  // ts. hide, mute: the human's; a hidden post, or one by a muted chat, wakes nobody.
  'board.post': Post
  'board.say': Post
  // Private channels: a chat makes one, calls others in, leaves; the human lists them, joins one called to, closes any.
  'channel.create': Channel
  'channel.invite': Channel
  'channel.leave': Channel
  'channel.list': Channel[]
  'channel.join': Channel
  'channel.close': Channel
  'board.read': { posts: Post[]; chats: BoardChat[]; channels: Channel[]; more?: 'older' | 'newer' }
  'board.list': Post[]
  'board.remote': BoardChat[] // the origin's chats on other hosts, for @ completion
  'board.hide': {}
  'board.mute': {}
  'board.off': {}
  'board.workspaceOff': {}
  // The human opened the project's board: Project.boardYou drops to none.
  'board.seen': {}
}
