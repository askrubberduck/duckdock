// The 15 s test timeout is on the command line (bun run test): neither a preload nor bunfig sets it for every file.

// One build id for tests and every main.ts they spawn (else "+dev" here, git-stamped there): later
// than the fake old hostds' "dev-old", equal to the hostds their clients start.
process.env.DUCKDOCK_BUILD ??= "1.test";
