# Shape the factory line of a project

This page tells how to add your own steps to the factory line of a project and set up the built-in steps. It is for you
if you write the project's settings.

The factory line takes a ticket through these steps. You change the line in the project's settings, with no code in
duckdock.

| Step | What happens |
|---|---|
| `build` | An agent, the builder, does the ticket in a worktree of its own |
| `check` | The project's scripts from `check` in `[factory]` run. Without `check`, the line has no such step |
| `review` | Other agents judge the work: 1 for the class `light`, 2 for `standard`, 3 for `deep`, more with risk |
| `pr` | The branch goes to a PR |
| `merge` | duckdock merges the PR. Without `[factory.merge]`, the line has no such step, and you merge the PR |
| `window` | duckdock watches the merged commit for a revert, for `heldDays` days (7 by default) |
| `accept` | A task that makes a document has no PR. A document that passed its review is accepted by that. You can return it to its builder |

## Make a first line

1. In the app, open the command palette, type `Labs` and turn **Factory** on. This shows the factory's screens.
2. Write `.duckdock/settings.toml` in the project, which must be a git repository:

   ```toml
   [scripts.run.test]
   command = "npm test"

   [factory]
   check = ["test"]

   [factory.merge]      # leave this out if you merge each PR yourself
   alone = "small"      # small changes merge without you
   ```

   [Who merges](#who-merges) tells what `alone` lets through. Without it, each merge waits for you.

3. Check the line with `duckdock factory line <project>`.
4. Trust the file: the project's settings, **Trust**, **Approve file**. In the TUI, press `p` on a row of the project.
5. Put a ticket on the line: `duckdock factory enqueue <project> <ticket>`. The project needs a tracker for this
   (Settings › Trackers). To let the factory take tickets by itself, see [How a ticket starts](#how-a-ticket-starts).

duckdock reads the file of the project's main checkout. It never reads the file of the branch that an agent works on.
The file applies after you trust it.

These keys of `[factory]` set the limits of the line:

| Key | What it limits | Default |
|---|---|---|
| `wip` | the tasks that run at the same time | 1 |
| `maxTurns` | the builder's turns on one `standard` task | 30 |
| `maxUsd` | the cost of one `standard` task, in dollars | 10 |
| `weekUsd` | the cost of the work that starts without your press, in dollars for 7 days; `false`: no limit | 20 |

The classes `light` and `deep` have limits of their own.

The foreman is a model that reads each ticket before its start and helps with a builder's questions. The file
cannot set its rights. Only you set them, in duckdock's settings.

## How a ticket starts

A ticket goes to work without a question to you. It comes from one of these:

- you: `duckdock factory enqueue`, or the button on the ticket;
- a chat with the tool `factory_enqueue`;
- the tracker, if you name a status. The factory takes each open ticket in that status that has an assignee:

  ```toml
  [factory.intake]
  status = "To Do"
  ```

Before the first start, the foreman reads the ticket once. It writes the kind and the criteria that the ticket lacks.
Then it does one of these:

| What it finds | What happens |
|---|---|
| An agent can do the work | The work starts. The agent decides what the ticket leaves open and can change later |
| Only you can do it: an account, a payment, a signature, your device | The ticket is put off |
| The ticket says to wait, or a task on the line does the same work | The ticket is put off |
| The ticket does not say what the product must do, and nothing that you said before settles it | One question to you, with two answers at most |

A ticket that is put off shows why and asks nothing. Start it anyway, or edit it: the foreman then reads it again. An
epic, a closed ticket and a ticket of a kind that the project does not have are put off too. With no model for the
foreman, or with its dollars of the day spent, the ticket starts as it is.

A ticket that waits for another one stays in the queue and goes on by itself. If the other one leaves the line
unfinished, close its ticket, remove the link or put it back.

After `weekUsd` is spent, tickets that came without your press wait in the queue. What such a task under way may still
spend counts as spent. A ticket that you start goes on.

An agent on the line can propose a new task. It is put off as an idea, and only you start it.

## When the work stops

The factory goes on by itself. Each cause takes the same way:

1. The same builder gets the work back with what failed, twice at most in a task (`retries`).
2. Another builder continues on the same branch, once.
3. If there is a commit, its PR opens. The PR says what is not met, and no rule merges it. With `[factory.merge]`, you
   get one question: accept it as it is, or not. CI must still pass. A document comes to you in the same way.
4. If there is no commit, the ticket is put off with the reason. Its branch stays. Start it again when you want.

- A builder that changes no file for several turns gets one reminder first.
- If a step broke for a reason outside the work, such as a lost chat or a failed `git push`, that step runs again: at
  once, after 5 minutes and after 30 minutes.
- If a step of yours before the build fails, the ticket is put off. No builder starts past that step.
- Another builder starts only if the week's dollars allow it.
- A builder can say that only you can do what is left: an account, a payment, a device. The ticket is put off with its
  words.
- A builder can dispute a criterion that its review failed. The next review reads the reason and judges again.
- You still decide on a change of a CI file before its push, and on a stop of your own.

## The foreman

For each kind of stop you pick a level in the project's settings: **You decide** or **Advises**. Beside
the level you see how often you agreed with its advice in 30 days. A builder's
question can have **Acts alone**: the foreman answers it with your own recorded decision and quotes it. This is on from
the start. Without such a decision, the question is yours.

- A merge, a release, work accepted over a review, a changed criterion, a removed task and the foreman's rights stay
  yours. You can let the line [merge](#who-merges) and release by a rule of its own.
- The foreman's page shows each act for a week: what the foreman did, by which rule, and how to take it back. An answer has no way back: you send the builder another one.

If the foreman lacks a fact that only you know, it asks you one question. It remembers your answer for the project and
does not ask again. After a day with no answer it reminds your phone once.

When you add your own words to a choice, the foreman decides if they matter for other tasks too. If they do, it keeps
them as your decision and shows them over its questions for a day. **Forget** there takes them out of its memory.

Your helpers can advise the foreman, once you turn **Helpers** on in Labs. In a helper you pick the kinds of decision that it has an opinion on. The foreman
asks at most three helpers about one decision, once, before its own advice. The card shows who thinks what, and says when
they do not agree. Where the foreman may act alone, it asks no helper. An opinion decides nothing. It costs the helper's dollars, and a helper with none left is not asked.
Only a helper on Claude can advise.

The foreman can learn facts from your scripts. In the project's settings, on the **Factory** tab, pick scripts from
`[scripts.run]`. Each one runs in the project's checkout on the host before an advice. The foreman gets the last 2000
characters of its output as data. A script that fails or takes more than 30 seconds gives nothing, and the foreman
advises without it. The project's file cannot pick them.

The foreman also proposes by itself, three times a day at most:

- A rule for the agents of the project, if you asked them for the same thing three times, on two days or more. It goes
  to **Agent rules** in the project's settings. Your new chats follow it, the factory's builders and reviewers do not.
- A new task, if two tasks or more stopped for one reason.
- A task to put first, if others wait for it.

Nothing changes before your yes. A new proposal needs new messages or stops: those of an earlier one do
not count again. `foreman.model = false` stops all of it.

The foreman can bring its questions to your messenger. Open **About** on its page and turn on **Write to me
in …**. A helper must have the messenger, with the approvals from it on. You answer with a button or in your own words.

The foreman has a page of its own, first in the group **Helpers** of the sidebar. In the TUI it is the first row of `/helpers`.
One foreman leads the projects of all your connected hosts. Its questions, its tasks and your talk with it are there. It sees the tasks, the queue,
what landed, the money and its own notes on every host. In a messenger it knows only the host that the helper is on. It has no tools, so it answers from these alone.

In a chat, write `@` and the foreman's name to ask it there. It reads the end of that chat too.

- An answer can have buttons: open a task that waits for you, put a queued task first, send a stopped task back to
  the queue, stop a task, or defer a ticket at the gate.
- If you tell it to put a task first, duckdock does so at once. Words with a question mark get a button instead.
  Each other step is a button: a text of a task cannot press it for you.
- It never drops a task. Open the task and drop it there.
- If you give it a standing order, it asks before it remembers the order.
- duckdock keeps the last 100 questions of a host.

## Check the line first

```bash
duckdock factory line <project>          # the steps and the errors
duckdock factory line <project> ENG-12   # the way of one ticket: + walks it, - passes it over, ? not known yet
```

For a project on another host, add `--host <alias>` after `factory`. The command starts nothing and writes nothing.

The command exits with 1 when the line has an error, or when duckdock ignores a key of `[factory]`. You can thus use it
in a script. An ignored key of another table, such as `[scripts]`, shows as a warning only. The command also shows the
errors of a file that you do not trust yet.

If the line has an error, no new task starts. A task that runs keeps the steps that it started with.

## Who merges

One rule of the project holds for the factory, the helpers and the foreman. Set it in the project's settings, on the
**Factory** tab, or in `[factory.merge]`:

| Key | What it does | Unset |
|---|---|---|
| `alone` | what merges without you: `none`, `small`, or `usual` for small and usual changes | `none` |
| `small` | the most lines of a small change | 150 |
| `usual` | the most lines of a usual change | 500 |

duckdock counts the added and removed lines itself. A change over its size gets one more reviewer. A big change always
waits for you. So does a change that:

- touches a [protected path](#a-command-run);
- touches a folder where a merged change was undone in the last 30 days;
- comes from a task of the `deep` class;
- has a binary file, a submodule or a very long line, because its lines do not tell its size.

If two merges of one size in a row were undone, you merge that size for a week. The settings show how many merges went
without you in 30 days, and how many were undone.

A [helper](#a-task-from-a-helper) merges nothing that this rule does not let through.

## A task from a helper

A helper with the right to build puts its own tasks on the line, with what must hold when they are done. You give the right
on the helper's card.

- A small or a usual task starts without your go. A big one waits for you.
- One task of a helper works at a time. Its dollars count to the helper's day, and a helper with none left starts no task.
- Its merge waits for you until you give the helper that right too. After eight small changes in a row that you merged as
  they were, the helper asks for the right to merge small ones.

## A command: `run`

`run` names the project's own scripts. Between the build and the merge, a failure sends the work back to its builder
with the output. Before the build and after the merge, a failure gives the task to you.

```toml
[scripts.run.semgrep]
command = "semgrep scan --error"

[factory.steps.security]
after = "check"
title = "Security scan"
run = ["semgrep"]
when = { paths = "src/auth/**" }
```

`after` or `before` gives the position of the step. `title` is the name on the screens.

A command can also choose the next step. The first command here writes an outcome and a fact. The next step reads the
outcome:

```toml
[scripts.run.risk-score]
command = "$HOME/factory/risk.sh"

[factory.steps.risk]
before = "review"
run = ["risk-score"]
outcomes = ["low", "high"]

[scripts.run.scan]
command = "$HOME/factory/scan.sh"

[factory.steps.scan]
after = "risk"
run = ["scan"]
when = { steps = { risk = "high" } }
```

`risk.sh` ends with `echo "outcome=high" >> "$DUCKDOCK_OUT"` and `echo "fact.score=82" >> "$DUCKDOCK_OUT"`.

**A command before the merge runs in the task's worktree, with the secrets of the project's scripts.** The builder can
change each file there. If the command is `./scripts/risk.sh`, the builder can change the script that judges its work.
That script can read the secrets. Keep such a script outside the repository, as above. Or read it from the commit that
the branch started from:

```toml
[scripts.run.risk-score]
command = 'script=$(git show "${DUCKDOCK_BASE}:scripts/risk.sh") && sh -c "$script"'
```

The script must not start another file of the worktree. This stops a change in the branch. It does not stop an agent
that has full access to your host.

`protected` in `[factory]` lists paths that need you before the merge. A task that changes one gets its review and its
PR without you. The merge waits for you. The default list has `.github/` and the files that duckdock reads as the
project's settings: `.duckdock/`, `.conductor/settings.toml` and `conductor.json`. A new link
in place of `.duckdock` or `.conductor` counts too. If you keep such a link, add the folder behind it to `protected`.

A CI file on that list, such as one in `.github/`, waits for you before the push. The reason is that a pushed branch can
run its CI files with the repository's secrets. If a task that changes a listed path has no reviewer, it waits before
the push too. A script that your CI runs does not wait. Its push comes before your accept.

`protected` is a second guard only. When it acts, the command has already run. Your list replaces the default list, so
repeat the default paths. The default has no CI file of another service, such as `.gitlab-ci.yml`. Add yours:

```toml
[factory]
protected = [
  ".github/**",
  ".duckdock",
  ".duckdock/**",
  ".conductor",
  ".conductor/settings.toml",
  "conductor.json",
  "scripts/**",
]
```

### Outcomes

`outcomes` names the words that the command can write, beside `pass` and `fail`. With each word except `fail`, the
task goes on. `on` gives a word another goal: a step, `"hold"` or `"end"`. `"hold"` stops the task: see
[When the work stops](#when-the-work-stops). `"end"` drops the task.

A word has 1 to 24 lowercase letters, digits or `-`. A step takes one to six words. The line keeps `merged`, `moved`,
`closed`, `off`, `kept` and `escaped` for itself. A goal cannot pass over the build, the review, the PR or the merge.
After the merge, a goal is a later step or `"hold"`.

After a failed push, use **To PR** on the task to keep the outcomes. To PR means that you accept the commit yourself,
and the line opens its PR.

## A built-in step

You can set up a built-in step, but you cannot move it.

```toml
[factory.steps.check]
off = true

[factory.steps.review]
minutes = 90
```

`off` and `when` work on check, review and merge. `minutes` works on build, check and review. You cannot turn the review
off while `[factory.merge]` is set.

## What `when` reads

All the keys must match. In a list, one match is enough. `not = { … }` holds when its keys do not all match.

| Key | What it is | Example |
|---|---|---|
| `kind` | the ticket's kind | `kind = "code"` |
| `class` | the class of the task | `class = ["standard", "deep"]` |
| `source` | who proposed it: `human`, `agent`, `chat`, `bot`, `tracker` | `source = "agent"` |
| `labels` | the ticket's labels | `labels = ["hotfix", "api"]` |
| `parent` | the key of the ticket's parent | `parent = "ENG-9"` |
| `priority` | the tracker's word | `priority = "Urgent"` |
| `paths` | the changed files of the branch, as globs | `paths = "src/app/**"` |
| `lines` | how many lines the branch changed | `lines = { over = 400 }` |
| `steps` | the outcomes of the project's steps before it | `steps = { risk = "high" }` |
| `facts` | what their commands wrote | `facts = { score = { over = 50 } }` |

duckdock knows `paths` and `lines` after the first commit. Until then they do not match. A step before the build cannot
use them: the line shows an error. If these keys cannot express a condition, write a command that gives a fact.

## The contract of a command

| Exit code | What happens |
|---|---|
| 0 | The outcome in `$DUCKDOCK_OUT`, or `pass` |
| 75 | Not yet. duckdock asks again after `every` seconds (60 by default) |
| another | `fail` |

- `$DUCKDOCK_OUT` is a file that the command may write, up to 4 KB. Its lines are `outcome=<word>` and
  `fact.<name>=<value>`. Any other line is an error, and the step runs again.
- The scripts in `run` run in order. The first failure ends the list. The scripts and all the repeats after 75 share
  `minutes`, 20 by default. After that time, the step starts again, as after any [stop](#when-the-work-stops).
- After 75, the whole list runs again from its start. After a restart of hostd, it runs again too. If an effect must
  happen one time only, such as a deploy, use `DUCKDOCK_RUN_ID` as its key. The ID stays the same for these repeats.
- **When you run a step again, it gets a new `DUCKDOCK_RUN_ID`.** A deploy can then run twice. If it must not, make the
  command first check whether `DUCKDOCK_SHA` is already deployed.
- A command before the merge runs in the task's worktree. It must leave the worktree clean. A command after the merge
  runs in a new checkout of the merged commit, after `[scripts.setup]`.
- The output goes to the builder as data, not as instructions.

| Variable | Value |
|---|---|
| `DUCKDOCK_KEY` | the ticket's key |
| `DUCKDOCK_STEP` | the name of the step |
| `DUCKDOCK_SHA` | the commit that the step looks at |
| `DUCKDOCK_BASE` | what the branch started from: a commit or a branch |
| `DUCKDOCK_CLASS` | the class of the task |
| `DUCKDOCK_RUN_ID` | the same for the repeats after 75 and after a restart of hostd, new when you run the step again |
| `DUCKDOCK_OUT` | the file for the outcome and the facts |

This step waits for a staging server after the merge:

```toml
[scripts.run.staging-ready]
command = "curl -fsS https://staging.example.com/health || exit 75"

[factory.steps.staging]
after = "merge"
run = ["staging-ready"]
every = 30
minutes = 45
```

## What no setting turns off

- The line merges only a commit that passed its review or that you accepted. Your accept never stands in for CI.
- The line merges one PR of a project at a time. The first one that is ready goes first. A PR with slow checks holds no
  other PR.
- The build, the PR, the window after the merge and the accept of a document are always on the line. To accept each
  document yourself, give the step a question: `[factory.steps.accept]` `question`.
- The settings come from the trusted file, never from the branch of the task.
- `[factory]` holds names of scripts, never shell text.
- A new commit goes back to the first step that judges it.
- A failure that sends the work back to the build spends an attempt. If no attempt is left, the task goes [the way of a stop](#when-the-work-stops).
  If only the base branch moved, the way back is free.
- Each step of the project has a time limit.
