# Shape the factory line of a project

The factory takes a ticket through a line of steps: plan, build, check, review, PR, merge, window, accept. A project
adds its own steps to this line and sets up the built-in ones. It does this in its settings, with no code in duckdock.

Write the settings in `.duckdock/settings.toml` of the project. duckdock reads the file of the project's main checkout,
never of the branch that an agent works on. The file applies after you trust it.

## Check the line first

```bash
duckdock factory line <project>          # the steps, the rules, the hooks and the errors
duckdock factory line <project> ENG-12   # the way of one ticket: + walks it, - passes it over, ? not known yet
```

The command starts nothing and writes nothing. It exits with 1 when the line has an error, or when duckdock ignores a key
of `[factory]`, so you can use it in a script. An ignored key of another table, such as `[scripts]`, shows as a warning
only. The command also shows the errors of a file that you do not trust yet.

With an error in the line, no new task starts. A task that runs keeps the steps and the rules that it started with.

## A command: `run`

`run` names the project's own scripts. Between the build and the merge, a failure sends the work back to its builder with
the output. Before the build and after the merge, a failure gives the task to the human.

```toml
[scripts.run.semgrep]
command = "semgrep scan --error"

[factory.steps.security]
after = "check"
title = "Security scan"
run = ["semgrep"]
when = { paths = "src/auth/**" }
```

`after` or `before` gives the place. `title` is the name on the screens.

A command can also choose the next step. This one writes an outcome and a fact, and the next step reads the outcome:

```toml
[scripts.run.risk-score]
command = "$HOME/factory/risk.sh"

[factory.steps.risk]
before = "review"
run = ["risk-score"]
outcomes = ["low", "high"]

[factory.steps.legal]
after = "risk"
ask = "human"
question = "Does the lawyer agree?"
when = { steps = { risk = "high" } }
```

`risk.sh` ends with `echo "outcome=high" >> "$DUCKDOCK_OUT"` and `echo "fact.score=82" >> "$DUCKDOCK_OUT"`.

**A command before the merge runs in the task's worktree, with the secrets of the project's scripts.** The builder can
change each file there. With `./scripts/risk.sh`, it can change the script that judges its work, and that script can read
the secrets. Keep such a script outside the repository, as above, or read it from the commit that the branch started from:

```toml
[scripts.run.risk-score]
command = 'script=$(git show "${DUCKDOCK_BASE}:scripts/risk.sh") && sh -c "$script"'
```

The script must not start another file of the worktree. This stops a change in the branch. It does not stop an agent that
has full access to your host.

`protected` in `[factory]` lists paths that need you before the merge. A task that changes one waits for you after its
review. This is a second guard only: the command has already run by then. Your list replaces the default one, so repeat it:

```toml
[factory]
protected = [".github/**", ".duckdock/**", "scripts/**"]
```

## A question: `ask`

`ask` is `"human"`, `"product"` or `"role:<name>"`. The outcomes become the buttons. The first outcome goes on. Each other
one goes back to the build, or to the step that `on` names. Before the build and after the merge, each other one gives the
task to the human, unless `on` gives another goal.

```toml
[roles.designer]
agent = "claude"
brief = "You check the screens against the design."

[factory.steps.design]
after = "review"
ask = "role:designer"
question = "Does the screen match the design?"
outcomes = ["ok", "redo", "unclear"]
on = { redo = "build", unclear = "hold" }
when = { paths = "src/app/**" }
```

`"hold"` gives the task to the human. `"end"` drops it. A role and the product have 60 minutes to
answer, unless `minutes` is set. After that the question is the human's. An agent of a step has the same time.

A role answers in a chat of the task. `"product"` is the role that `[factory.product]` names. It answers in its one chat
for the whole project, one question at a time, and its answer goes into the journal. The watch (`[factory.watch]`) checks
the answer before it counts. Without a watch, or with one that is not admitted yet, you confirm each answer. The wait
behind its other questions counts in the product's minutes.

After a failed push, use To PR to keep the answers.

## An agent: `agent`

The agent gets a chat of its own and does one piece of work. It only reads, unless `write` is true. An agent that writes
stands after the build and before the review, so the review sees its commit.

```toml
[factory.steps.docs]
before = "review"
agent = { agent = "claude", model = "sonnet" }
write = true
instruction = "Update docs/ for this change."
when = { labels = "api" }
```

`row = "<row>"` in place of `agent` takes the model from a row of the model matrix.

## A built-in step

You can set up a built-in step, but you cannot move it.

```toml
[factory.steps.plan]
off = true

[factory.steps.review]
skip = ["race", "diverge"]
minutes = 90
```

`off` and `when` work on plan, check, review and merge. `minutes` works on plan, build, check and review. `skip = ["race"]`
builds with one agent only. `skip = ["diverge"]` keeps the builder when a review does not converge.

## A rule: `[[factory.rules]]`

A rule decides ahead for the tasks that its `when` describes. The last rule that matches wins, key by key.

```toml
[[factory.rules]]
when = { labels = "hotfix" }
set = { class = "light", rank = "first" }

[[factory.rules]]
when = { paths = "migrations/**", lines = { over = 400 } }
set = { class = "deep", reviewers = 3 }

[[factory.rules]]
when = { source = "agent", kind = "bug" }
set = { maxUsd = 3, maxTurns = 10 }
go = true

[factory.kinds.bug]
done = "commits"
instruction = "Reproduce the bug first, then fix it."
```

- `set` takes `class` (`light`, `standard`, `deep`), `reviewers`, `maxUsd`, `maxTurns` and `rank = "first"`.
- The class and the place that you give by hand win over each rule. Your class brings its own number of reviewers, but a
  rule can add reviewers at a new commit.
- The rules apply when a task goes on the line, and again when its run starts. A later edit is for new runs.
- A new commit can raise the class and the number of reviewers. It never lowers them.
- `go = true` lets a proposal start without you, within the week's cap (`weekUsd`). It needs `source`: `agent`, `chat`
  or `tracker`. With no such rule, a proposal waits at the gate.

**A rule on a label gives power to each person who can label a ticket.** The same is true for a priority and a parent.
Before you write `go = true` or a lighter class on a label, check who can set it in your tracker.

## A hook: `[[factory.hooks]]`

A hook runs a command on an event of the line. It never holds or moves a task.

```toml
[scripts.run.notify]
command = "./scripts/notify.sh"

[[factory.hooks]]
on = ["held", "merged", "step:check:fail", "ended:escaped"]
run = ["notify"]
```

- The events are `held`, `queued`, `started`, `pr`, `merged`, `ended`, `ended:<end>`, `step:<step>` and
  `step:<step>:<outcome>`.
- The command also gets `DUCKDOCK_EVENT`, and `DUCKDOCK_WHY` with the code of the reason.
- It has one minute. A failure is a line in the task's log.
- duckdock sends an event at most once. It does not repeat an event that came while hostd was down.
- Two hooks of a project run at one time. When 50 more wait, duckdock leaves out the next one.
- No hook runs while the line is halted or while its settings have an error. duckdock does not send the event later.

**A hook runs in the project's own checkout, beside your uncommitted work.** Let it send messages. Do not let it change
files.

## What `when` reads

All the keys must match. In a list, one match is enough. `not = { … }` holds when its keys do not all match.

| Key | What it is | Example |
|---|---|---|
| `kind` | the ticket's kind | `kind = "code"` |
| `class` | the class of the task | `class = ["standard", "deep"]` |
| `source` | who proposed it: `human`, `agent`, `chat`, `tracker` | `source = "agent"` |
| `labels` | the ticket's labels | `labels = ["hotfix", "api"]` |
| `parent` | the key of the ticket's parent | `parent = "ENG-9"` |
| `priority` | the tracker's word | `priority = "Urgent"` |
| `paths` | the changed files of the branch, as globs | `paths = "src/app/**"` |
| `lines` | how many lines the branch changed | `lines = { over = 400 }` |
| `steps` | the outcomes of the project's steps before it | `steps = { risk = "high" }` |
| `facts` | what their commands wrote | `facts = { score = { over = 50 } }` |

`paths` and `lines` are known after the first commit. Until then they do not match. For a condition that these keys cannot
say, write a command that gives a fact.

## The contract of a command

| Exit code | What happens |
|---|---|
| 0 | The outcome in `$DUCKDOCK_OUT`, or `pass` |
| 75 | Not yet. duckdock asks again after `every` seconds (60 by default) |
| another | `fail` |

- `$DUCKDOCK_OUT` is a file that the command may write, up to 4 KB. Its lines are `outcome=<word>` and
  `fact.<name>=<value>`. Any other line gives the task to the human.
- The names in `run` run in order, and the first failure ends the list. They share `minutes`, 20 by default, with all the
  repeats after 75. After that the task is the human's.
- After 75 the whole list runs again from its start. After a restart of hostd it runs again too. For an effect that must
  happen once, such as a deploy, use `DUCKDOCK_RUN_ID` as its key: it stays the same for these repeats.
- **When you run a step again, it gets a new `DUCKDOCK_RUN_ID`.** A deploy can then run twice. If it must not, let the
  command first check whether `DUCKDOCK_SHA` is already deployed.
- A command before the merge runs in the task's worktree. It must leave the tree clean. One after the merge runs in a new
  checkout of the merged commit, after `[scripts.setup]`.
- The output goes to the builder as data, not as instructions.

| Variable | Value |
|---|---|
| `DUCKDOCK_KEY` | the ticket's key |
| `DUCKDOCK_STEP` | the name of the step |
| `DUCKDOCK_SHA` | the commit that the step looks at |
| `DUCKDOCK_BASE` | what the branch started from: a commit or a branch |
| `DUCKDOCK_CLASS` | the class of the task |
| `DUCKDOCK_RUN_ID` | the same for the repeats after 75 and after a restart of hostd, new when you run the step again |
| `DUCKDOCK_OUT` | the file for the outcome and the facts; a hook has none |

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

- The line merges only a commit that passed its review.
- The build, the PR, the window after the merge and the accept of a document are always on the line.
- The settings come from the trusted file, never from the branch of the task.
- `[factory]` holds names of scripts, never shell text.
- A new commit goes back to the first step that judges it.
- Each way back to the build spends an attempt. With no attempt left, the task is the human's.
- Each step of the project has a time limit. A question to the human has none.

## `factory.auto` is gone

Write each `[[factory.auto]]` again as a rule with `go = true`. Until then duckdock ignores it, and each proposal waits at
the gate. `duckdock factory line` shows it and exits with 1.

| Before | Now |
|---|---|
| `from = "agent"` | `when = { source = "agent" }` |
| `maxUsd = 3` | `set = { maxUsd = 3 }` |
| `maxTurns = 10` | `set = { maxTurns = 10 }` |

The first match won before. Now the last one wins, so put the most important rule last.
