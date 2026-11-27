// `import x from "./a.png" with { type: "file" }`: its path, embedded by bun build --compile (serve/remote.ts icons).
declare module '*.png' {
  const path: string
  export default path
}
// A shell script imported `with { type: "text" }` (client/host-prep.ts sends host-prep.sh to a server).
declare module '*.sh' {
  const text: string
  export default text
}
