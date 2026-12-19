// NOTE: The Worker type-checks against Cloudflare's runtime types, not Node's.
// Tests run in Node, and audioRepair.test.ts uses these two modules to run the
// real handler on an in-memory D1. Only what it uses is declared; Worker code
// must not import them.

declare module 'node:sqlite' {
  export class DatabaseSync {
    constructor(path: string)
    exec(sql: string): void
    prepare(sql: string): {
      setReturnArrays(enabled: boolean): void
      all(...params: Array<unknown>): Array<unknown>
    }
  }
}

declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readdirSync(path: string): Array<string>
}
