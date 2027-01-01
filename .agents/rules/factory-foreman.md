---
paths:
  - "src/hostd/factory/{acts,answers,causes,did,engine,foreman,gate,human,line,offers,roles,similar,talk-line,waits}.ts"
  - "src/hostd/factory/{answers,gate,waits,watch}.test.ts"
  - "src/hostd/factory/policy/{causes,foreman,offers,policy,signals,talk}*.ts"
  - "src/protocol/factory/{acts,decisions,foreman,talk,waits}.ts"
  - "src/protocol/rpc/factory.ts"
  - "src/schema/params/factory.ts"
  - "src/hostd/server/factory.ts"
  - "src/schema/external/foreman.ts"
  - "src/client/factory/{foreman,foreman-did,foreman-settings,foreman-feed,foremen,held-by,line-talk,offer}.ts"
  - "src/client/mock/factory*.ts"
  - "src/app/factory/{cause,did,feed,foreman,foreman-about,foreman-page,offer}*.tsx"
  - "src/tui/items/foreman.ts"
---
# Factory: the foreman

- An advice form (`QuestionForm`) has at most two answers.
- The foreman's model reads the files of an asking task's folder (the human, 2026-12-31): reads and searches alone,
  bounded to that folder by hostd (`reads`, `src/hostd/decide.ts`). Never for a ticket before its start, and never in
  the talk. A file is no proof (`proves`). It has no other tool.
- The foreman moves nothing. It advises on a builder's question alone: a stop is the ladder's (`factory.md`). hostd
  checks each answer and quotes the facts itself.
- What the foreman's model reads is a row of `SOURCES` (`src/hostd/factory/policy/foreman.ts`). Never add text to
  `foremanCase` for a new fact.
- A helper's opinion (`src/hostd/factory/roles.ts`; the human, 2026-12-28) acts on nothing and is never a proof. hostd
  asks at most `MAX_ADVISERS` before the foreman's call, once a wait, on the helper's own dollars. The human's word to the foreman
  asks them no second time. It asks none on a stop that the foreman may settle itself: no card would show them. The screens show a disagreement (`viewsOf`, `src/client/factory/foreman.ts`), never hide it.
- What the line around a task tells the foreman is a row of `SIGNALS` (`src/hostd/factory/policy/signals.ts`): code finds
  it, with no model. A new signal needs real cases that it is right on: words that two titles share do not find a
  duplicate.
- A quote from the line has two texts: `text` for the model, `signal` for the screens to say in the human's language.
- Before a ticket's first start the foreman's model says once what the line does with it: start, aside or ask
  (`specAsk`, `src/hostd/factory/policy/foreman.ts`). In doubt it starts. Change that text only after a run on past
  tickets: a wider one took finished tasks for the human's.
- A question at the intake is one of the product that is hard to change later. An answer, a ready one or the human's own
  words, is the go. The builder and its reviewers get it (`goNote`), and the foreman remembers it.
- An advice with no act is a question to the human (`askedBy`), with two answers at most. `ANSWER_ACTS` may go ahead with
  one: acts that need no words and that a later act undoes. Never add a drop, a merge or an accept to it.
- The human's answer is a `decision` in the foreman's memory (`notes`, owner `foreman`). The memory enters each case as
  facts (`memoryFacts`). Words of their own are kept only when the model says that they answer the question.
- A kept answer starts with the question in quotes (`keptText`): a builder may have asked it, so its words are no proof.
- The human's words in an act or to the foreman become a `decision` too, when the model says that they hold for other
  tasks (`keepWords`). hostd stores them as they were said, never the model's words. The foreman's own draft is not one.
- The foreman proposes by itself (`src/hostd/factory/offers.ts`): a rule, a task, a task to put first. Three a day and
  three open at most (`roomFor`). It acts only on the human's yes, and never proposes a declined one again.
- A proposal stands on records that hostd checks (`src/hostd/factory/policy/offers.ts`): a rule on three messages of the
  human from two days, a task on two tasks. The model names them, and hostd quotes them. Those of an
  earlier proposal serve no new one (`fresh`), so a no holds in other words too.
- A rule that the human took is a line of `agentRules`, not of `prompt`: a local `prompt` hides the lower layers' one.
  The line's own chats never get it: "merge on green" would send a builder past the review.
- The factory is one over all the hosts, and so is its foreman, with one conversation (the human, 2026-12-29). Only a
  project whose foreman is on enters it. A chat that calls the foreman is read by its own project's model alone.
- A host does not know the others. The client merges the talks and asks one host (`readTalk`, `askLine`,
  `src/client/factory/line-talk.ts`), with the facts of the others and their last answers (`factory.chat_facts`). A step for
  another host's project goes to that host (`lineAct`). A messenger's talk knows its own host alone.
- That talk (`src/hostd/factory/talk-line.ts`) is one call without tools an answer. The model names tasks
  by number, and hostd allows only `open` and the steps of `TALK_DOES` that the task is open to (`talkSays`). Of the
  human's words, only an order to put a task first acts at once: the queue's order can always go back. That they ordered
  a step is the model's word, and it reads the builders' text too: any other step is a button (the human, 2026-12-31),
  on the task as the answer read it (`seen`). A new step goes there only with its way back. A drop and any other act
  stay on the task's own card.
- The model never says that something was done: hostd's own line says it (`did`). An order goes into the memory
  (`order`) only on the human's yes.
- The foreman's model names the cause of each failed review and of each escape (`src/hostd/factory/causes.ts`). Only
  `foreman.model = false` stops it. No level does. Its dollars are the foreman's: past half of a day's limit it waits.
- A cause goes to the human after two tasks failed for it (the human, 2026-12-27). The card shows each failure and the
  whole task. A yes puts that task on the line. It becomes a check or a rule of the project, never a text in a prompt.
- The Causes tab lists a cause from its second task on (`factory.causes`). A change is judged only by the tasks after it
  landed, and by fewer than ten not at all (`causeNow`, `src/client/factory/foreman-feed.ts`).
- A failure counts from the human's last no, or from the landing of the last change against its cause. While that
  change is on the line, hostd asks nothing.
- An advice belongs to one wait (`factory_advice.wait`). An act carries the advice's id, and `refusalOf` refuses a
  stale one.
- `factory.foreman_ask` and `factory.foreman_undo` are the human's alone, never an agent's.
- An advice, and each text of the foreman's page (`src/client/factory/foreman-feed.ts`), has no codes: no ticket key, criterion
  id, round or commit. hostd's own words (`doesOf`) say what an answer does, never the model's.
- Read the human's level for a kind of decision through `advisesOn`. A new kind goes into `FOREMAN_KINDS` only with
  the advice behind it: a control that changes nothing is a defect. Merge, release, a change of a criterion and the
  foreman's own rights are never a kind.
- The foreman answers a builder's question by itself only with the human's recorded decision or order, unless the
  human turned that off (the human, 2027-01-01). The builder gets the record's text with the answer.
- An act on a question or a twin needs its `proof` (`proves`): one fact that settles it alone. A builder's, a ticket's or
  the model's words are never a proof. Without one, the question is the human's.
- `nearest` (`src/hostd/factory/similar.ts`) only picks whose text the model reads: it never decides that two tasks are
  the same.
- Each act without the human is a row of `did` (`src/hostd/factory/did.ts`) with its rule and its way back. A new act
  brings its own undo there (`didUndo`), or says that there is none. An undone act counts as one that did not help. So
  does a twin that the human brings back while the other task is on the line.
- The limits and the foreman in a copy's local layer turn no line on (`effective`).
- No agent decides what the product must do for the human (the human, 2026-12-22). A builder's question is the
  human's, but for one that their own record settles.
