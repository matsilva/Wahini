// Test doubles for the Worker's Cloudflare bindings: D1 on an in-memory
// SQLite database (node:sqlite) with every migration applied, and R2 in a
// Map. Only tests import this module.

import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

// FAKE D1

export const fakeD1 = (): D1Database => {
  const db = new DatabaseSync(':memory:')
  for (const file of [...readdirSync('migrations')].sort()) {
    db.exec(readFileSync(`migrations/${file}`, 'utf8'))
  }
  const statement = (sql: string, params: ReadonlyArray<unknown>) => {
    const run = (asArrays: boolean) => {
      const prepared = db.prepare(sql)
      prepared.setReturnArrays(asArrays)
      return prepared.all(...params)
    }
    return {
      bind: (...next: ReadonlyArray<unknown>) => statement(sql, next),
      all: async () => ({ results: run(false), success: true, meta: {} }),
      raw: async () => run(true),
      run: async () => ({ results: run(false), success: true, meta: {} }),
      first: async () => run(false)[0] ?? null,
    }
  }
  const fake = {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: ReadonlyArray<{ all: () => unknown }>) =>
      Promise.all(statements.map(prepared => prepared.all())),
    exec: async (sql: string) => {
      db.exec(sql)
      return { count: 0, duration: 0 }
    },
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- a test double with only what the Worker calls
  return fake as unknown as D1Database
}

// FAKE R2

interface StoredObject {
  readonly bytes: Uint8Array
  readonly etag: string
  readonly httpMetadata: R2HTTPMetadata
  readonly customMetadata: Record<string, string>
}

export const fakeR2 = () => {
  const objects = new Map<string, StoredObject>()
  let writes = 0
  let version = 0

  const describe = (key: string, object: StoredObject) => ({
    key,
    size: object.bytes.byteLength,
    etag: object.etag,
    httpEtag: `"${object.etag}"`,
    httpMetadata: object.httpMetadata,
    customMetadata: object.customMetadata,
  })

  const bucket = {
    head: async (key: string) => {
      const object = objects.get(key)
      return object === undefined ? null : describe(key, object)
    },
    get: async (
      key: string,
      options?: { range?: { offset: number; length: number } },
    ) => {
      const object = objects.get(key)
      if (object === undefined) {
        return null
      }
      const range = options?.range
      const bytes =
        range === undefined
          ? object.bytes
          : object.bytes.slice(range.offset, range.offset + range.length)
      return {
        ...describe(key, object),
        body: new Response(bytes.slice()).body,
        arrayBuffer: async () => bytes.slice().buffer,
      }
    },
    put: async (
      key: string,
      value: Uint8Array | ArrayBuffer,
      options?: {
        httpMetadata?: R2HTTPMetadata
        customMetadata?: Record<string, string>
        onlyIf?: { etagMatches?: string }
      },
    ) => {
      const current = objects.get(key)
      const required = options?.onlyIf?.etagMatches
      if (required !== undefined && current?.etag !== required) {
        return null
      }
      writes++
      const object: StoredObject = {
        bytes: new Uint8Array(value).slice(),
        etag: `v${++version}`,
        httpMetadata: options?.httpMetadata ?? {},
        customMetadata: options?.customMetadata ?? {},
      }
      objects.set(key, object)
      return describe(key, object)
    },
    delete: async (keys: string | ReadonlyArray<string>) => {
      for (const key of typeof keys === 'string' ? [keys] : keys) {
        objects.delete(key)
      }
    },
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- a test double with only what the Worker calls
    bucket: bucket as unknown as R2Bucket,
    objects,
    writes: () => writes,
  }
}
