// `bun run app:dev`: starts `duckdock serve` (its stdin is our pipe, so it exits with us) and the
// hot-reloading page server, then prints the page URL carrying serve's endpoint.
const serve = Bun.spawn(["bun", "src/main.ts", "serve"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
let line = "";
for await (const c of serve.stdout.pipeThrough(new TextDecoderStream())) if ((line += c).includes("\n")) break;
const { port, token } = JSON.parse(line);
const page = Bun.spawn(["bun", "--hot", "--port=5199", "./src/app/index.html"], { stdio: ["inherit", "inherit", "inherit"] });
console.log(`duckdock app: http://localhost:5199/?port=${port}&token=${token}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (page.kill(), serve.kill(), process.exit(0)));
await page.exited;
serve.kill();
