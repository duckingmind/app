// Only the Vite build plugin reads the task source. The browser bundle does
// not otherwise need Node globals or the SDK's private development types.
declare module 'node:fs' {
  export function readFileSync(path: URL, encoding: 'utf8'): string
}
