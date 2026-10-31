// A stylesheet imported `with { type: "text" }` (tui/views.tsx reads the app's tokens.css).
declare module "*.css" {
  const text: string;
  export default text;
}
