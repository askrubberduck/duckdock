// `import x from "./a.png" with { type: "file" }`: its path, embedded by bun build --compile (serve/remote.ts icons).
declare module "*.png" {
  const path: string;
  export default path;
}
