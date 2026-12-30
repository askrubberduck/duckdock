// `import x from "./a.png" with { type: "file" }`: its path, embedded by bun build --compile (serve/remote/remote.ts icons).
declare module '*.png' {
  const path: string
  export default path
}
// A shell script imported `with { type: "text" }` (client/hosts/prep.ts sends client/hosts/prep.sh to a server).
declare module '*.sh' {
  const text: string
  export default text
}
// The same for a program that runs in a container (hostd/box/relay.py).
declare module '*.py' {
  const text: string
  export default text
}
// rrweb's recorder, which hostd gives to a page (hostd/screens/mirror.ts).
declare module '*/record.min.js' {
  const text: string
  export default text
}
