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
// The same for a program that runs in a container (hostd/lend-relay.py).
declare module '*.py' {
  const text: string
  export default text
}
// rrweb's recorder, which hostd gives to a page (hostd/screen-mirror.ts).
declare module '*/record.min.js' {
  const text: string
  export default text
}
