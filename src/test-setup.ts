import { setDefaultTimeout } from "bun:test";

// git- and hostd-heavy tests take 1-3 s alone and pass 5 s under load.
setDefaultTimeout(15_000);

// One build id for tests and every main.ts they spawn (else "+dev" here, git-stamped there): later
// than the fake old hostds' "dev-old", equal to the hostds their clients start.
process.env.DUCKDOCK_BUILD ??= "1.test";
