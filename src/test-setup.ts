import { setDefaultTimeout } from "bun:test";

// git- and hostd-heavy tests take 1-3 s alone and pass 5 s under load.
setDefaultTimeout(15_000);
