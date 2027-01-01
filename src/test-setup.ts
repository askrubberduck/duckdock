// The 15 s test timeout and --parallel are on the command line (bun run test): neither a preload nor bunfig sets it for every file.

// One build id for tests and every main.ts they spawn (else "+dev" here, git-stamped there): later
// than the fake old hostds' "dev-old", equal to the hostds their clients start.
process.env.DUCKDOCK_BUILD ??= '1.test'

// Every hostd process a test starts (a bridge's, detached) exits once this test process is gone (hostd/main.ts): a
// killed run never reaches the tests' own cleanup. Its own pid, never a parent run's.
process.env.DUCKDOCK_TEST_PID = String(process.pid)
// The containers they make carry a label (hostd/box/docker.ts), by which the next scripts/test.sh removes a killed run's.
process.env.DUCKDOCK_TEST_BOXES = '1'

// A bridge's start and a refresh (node/proc.ts loginPath, reloadPath) read the login PATH through `$SHELL -lic`, and a
// project's scripts run in `$SHELL -lc`: else the user's own zsh with its whole profile (nvm and the like) each time. A
// test that cares passes its own SHELL.
process.env.SHELL = '/bin/sh'

// The claude SDK's transcript reader (session.import, a chat's title) never looks in the user's own config dir; a
// test that wants transcripts points it at its own.
process.env.CLAUDE_CONFIG_DIR = `${(await import('node:os')).tmpdir()}/dd-test-no-claude-config`
// Nor does hostd's usage scan read the user's own transcripts (it reads these agents' homes).
process.env.GROK_HOME = `${(await import('node:os')).tmpdir()}/dd-test-no-grok-home`
process.env.CODEX_HOME = `${(await import('node:os')).tmpdir()}/dd-test-no-codex-home`
// Nor the user's client config: its prefs' "off" would keep every test's local client from starting hostd (client/hosts/conn.ts open).
process.env.XDG_CONFIG_HOME = `${(await import('node:os')).tmpdir()}/dd-test-no-config`
const tmp = (await import('node:os')).tmpdir()
// Nor the user's git config (pull.rebase, filters, signing): every git a test or its hostd runs reads this file alone.
// It skips the auto gc and maintenance a commit may start. A test that wants its own points GIT_CONFIG_GLOBAL elsewhere.
const gitconfig = `${tmp}/dd-test-gitconfig`
// Written aside and renamed: a parallel file's git never reads it half written.
await Bun.write(
  `${gitconfig}.${process.pid}`,
  '[user]\n\tname = t\n\temail = t@t\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n',
)
;(await import('node:fs')).renameSync(`${gitconfig}.${process.pid}`, gitconfig)
process.env.GIT_CONFIG_GLOBAL = gitconfig
process.env.GIT_CONFIG_NOSYSTEM = '1'
// Nor this machine's gh: the PR polls run every 200 ms (below) and a working item's asks gh about its branch. This gh
// fails as the real one does on a test's local origin. A test that wants gh puts its own first (fakeGh).
const bin = `${tmp}/dd-test-bin`
;(await import('node:fs')).mkdirSync(bin, { recursive: true })
await Bun.write(`${bin}/gh.${process.pid}`, '#!/bin/sh\necho "gh: none in tests" >&2\nexit 1\n')
;(await import('node:fs')).chmodSync(`${bin}/gh.${process.pid}`, 0o755)
;(await import('node:fs')).renameSync(`${bin}/gh.${process.pid}`, `${bin}/gh`)
// Nor this machine's agents: an installed one is probed and asked for its models or a login, so a run would depend on it
// and reach its vendor. A test that wants one puts its own first. (opencode-real.test.ts opts in to the real one.)
const agents = ['agy', 'claude', 'codex', 'grok', 'opencode'].filter(
  (a) => a !== 'opencode' || process.env.OPENCODE_REAL !== '1',
)
// A bare bun test keeps the dir: an earlier run's stub would hide the real one.
if (process.env.OPENCODE_REAL === '1') (await import('node:fs')).rmSync(`${bin}/opencode`, { force: true })
for (const a of agents) {
  await Bun.write(`${bin}/${a}.${process.pid}`, `#!/bin/sh\necho "${a}: none in tests" >&2\nexit 127\n`)
  ;(await import('node:fs')).chmodSync(`${bin}/${a}.${process.pid}`, 0o755)
  ;(await import('node:fs')).renameSync(`${bin}/${a}.${process.pid}`, `${bin}/${a}`)
}
// The tests start tens of thousands of gits. Apple's own binary starts in half the time of Homebrew's and of the
// /usr/bin one, which looks it up each time. Xcode's: a link to the CommandLineTools' looks for its helpers in Xcode too.
const appleGit = '/Applications/Xcode.app/Contents/Developer/usr/bin/git'
if ((await import('node:fs')).existsSync(appleGit)) {
  ;(await import('node:fs')).rmSync(`${bin}/git.${process.pid}`, { force: true })
  ;(await import('node:fs')).symlinkSync(appleGit, `${bin}/git.${process.pid}`)
  ;(await import('node:fs')).renameSync(`${bin}/git.${process.pid}`, `${bin}/git`)
}
process.env.PATH = `${bin}:${process.env.PATH}`
// Nor opencode's DB or agy's conversations and login; a test points them at its own (hostd/usage/fixtures.ts).
const { vendorData } = await import('./node/proc.ts')
vendorData.opencode = () => `${tmp}/dd-test-no-opencode/opencode.db`
vendorData.antigravity = () => `${tmp}/dd-test-no-agy/conversations`
vendorData.agyLogins = () => []

// No real Codex title calls from in-process hostds; a test stubs its own.
const { titling } = await import('./hostd/sessions/titles.ts')
titling.title = async () => {
  throw new Error('auto titles are off in tests')
}

// The factory line ticks 8× as often, a hub joins 50×, the PR polls (the line's intake and PR facts, the hub's
// placing) run every 200 ms: tests wait for a count of ticks or polls (hostd-harness.ts aTick, polls), never for a
// time. hostd reads them at its start, so every hostd of a run gets the same.
const { limits } = await import('./node/limits.ts')
Object.assign(limits, {
  factoryTickMs: 250,
  automationTickMs: 100,
  alarmTickMs: 50,
  alarmChecksMs: 100,
  hubLeaveMs: 100,
  hubHandleMs: 500,
  prPollMs: 200,
  termAgentsMs: 50,
  termEndMs: 1000,
  folderRetryMs: 50,
  folderPassMs: 300,
  folderCheckMs: 100,
  folderProbeMs: 1000,
  eofMs: 500,
  boxTickMs: 500,
  poolLoadMs: 500,
  boxLostMs: 1500,
  boxAnswerMs: 1500,
  poolRoomMs: 20_000,
  poolExpireMs: 200,
  botSiftMs: 0, // no test starts the real claude
  poolPatienceMs: 0, // a scenario sees both sides of the wait
  poolReadyMs: 3_600_000, // a test's host installs nothing
  boxRoomMs: 500,
})

// Nor Mutagen's release: a test that installs it has its own (hostd/folders/host.test.ts).
const { mutagenRelease } = await import('./hostd/folders/mutagen-files.ts')
mutagenRelease.url = 'http://127.0.0.1:1/'
// Nor scrcpy's and serve-sim's, unless a real device is named for its test (hostd/screens/android.test.ts, hostd/screens/ios.test.ts).
const { scrcpyRelease } = await import('./hostd/screens/scrcpy.ts')
if (!process.env.ANDROID) scrcpyRelease.url = 'http://127.0.0.1:1/'
const { simRelease } = await import('./hostd/screens/ios.ts')
if (!process.env.IOS) simRelease.url = 'http://127.0.0.1:1/'

// Nor the real claude for its login (hostd resolves the account at every adapter start); a test passes its own.
const { accountProbe } = await import('./hostd/agents/accounts.ts')
accountProbe.claudeStatus = async () => null
accountProbe.claudeProfile = () => null
accountProbe.grokEmail = async () => null

// Nor this machine's agent CLIs for host.status (an in-process hostd finds them on PATH): their speed is the host's, up
// to 20 s each. A hostd process a test spawns (bridge) runs its own stand-ins.
const { authProbe } = await import('./hostd/agents/auth-probe.ts')
authProbe.fixed = { auth: 'unknown', detail: 'not asked in tests' }

// Each test starts with the fake agent's records empty: under --no-isolate a worker keeps its modules across files,
// and a count of another file's starts or sends would land in this one's.
const { beforeEach } = await import('bun:test')
const { fakeCalls, fakeForks, fakeSends } = await import('./adapters/fake.ts')
beforeEach(() => void (fakeCalls.splice(0), fakeSends.splice(0), fakeForks.calls.splice(0), (fakeForks.fail = false)))

// No test may leave a hostd answering in a home it registered (src/test-hostd.ts): the run fails naming it. Report
// only: nothing is stopped or signalled here. The registry is this process's own, so under --parallel each file's check covers
// its own homes.
const { afterAll } = await import('bun:test')
const { leakedHostds, runEnds } = await import('./test-hostd.ts')
// No runFile group outlives its test process (node/proc.ts running). A SIGKILLed worker skips both: the fake scripts' own
// waits are bounded for that.
const { killRunning } = await import('./node/proc.ts')
process.on('exit', killRunning)
afterAll(async () => {
  await runEnds() // the harnesses' templates and rigs
  killRunning()
  let left = await leakedHostds()
  for (let i = 0; i < 10 && left.length; i++) (await Bun.sleep(100), (left = await leakedHostds())) // a stopping one gets a moment
  if (left.length) throw new Error(`tests left a hostd running, answering in: ${left.join(', ')}`)
})
