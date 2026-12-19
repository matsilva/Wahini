// The audio route end to end, through the real Worker handler, on an
// in-memory D1 (node:sqlite) and R2.

import { Effect, Layer, Option } from 'effect'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'

import { D1Client } from '@effect/sql-d1'

import { SongId, TakeId } from '../shared/domain'
import { normalizeWebmOpus } from '../shared/webm'
import { PACKETS, chromeRecording } from '../shared/webmFixture'
import { Env, type WorkerEnv } from './env'
import { makeHandler } from './index'
import { PLAYBACK_METADATA_KEY } from './playableAudio'
import { Store } from './store'
import * as Studio from './studio'

// FAKE D1

const fakeD1 = (): D1Database => {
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

const fakeR2 = () => {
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

// SETUP

const songId = SongId.make('song-1')
const takeId = TakeId.make('take-1')
const audioKey = `takes/${songId}/${takeId}`
const origin = 'https://wrens.example'

let env: WorkerEnv
let handler: ReturnType<typeof makeHandler>
let r2: ReturnType<typeof fakeR2>
let sqlite: D1Database

const storeOldTake = async (
  bytes: Uint8Array,
  mimeType: string,
  durationMs: number | null,
) => {
  await sqlite
    .prepare(
      `INSERT INTO songs (id, title, status, primary_take_id, created_at, updated_at)
           VALUES (?, 'Ghosts', 'Released', ?, 0, 0)`,
    )
    .bind(songId, takeId)
    .run()
  await sqlite
    .prepare(
      `INSERT INTO takes (id, song_id, number, source, mime_type, size_bytes, duration_ms, audio_key, created_at)
           VALUES (?, ?, 1, 'Recording', ?, ?, ?, ?, 0)`,
    )
    .bind(takeId, songId, mimeType, bytes.byteLength, durationMs, audioKey)
    .run()
  // Stored the way takes were before playableAudio: no custom metadata.
  await r2.bucket.put(audioKey, bytes, {
    httpMetadata: { contentType: mimeType },
  })
}

const takeRow = () =>
  sqlite
    .prepare('SELECT size_bytes, duration_ms FROM takes WHERE id = ?')
    .bind(takeId)
    .first<{ size_bytes: number; duration_ms: number | null }>()

const fetchAudio = (range?: string) =>
  handler(
    new Request(`${origin}/api/takes/${takeId}/audio`, {
      headers: range === undefined ? {} : { range },
    }),
  )

const bytesOf = async (response: Response) =>
  new Uint8Array(await response.arrayBuffer())

beforeEach(() => {
  r2 = fakeR2()
  sqlite = fakeD1()
  env = {
    ASSETS: { fetch: async () => new Response('shell') },
    DB: sqlite,
    AUDIO: r2.bucket,
    ARTIST_USERNAME: 'artist',
    ARTIST_PASSWORD: 'secret',
    ARTIST_NAME: 'The Wrens',
  }
  handler = makeHandler(env)
})

describe('takes recorded before the WebM rewrite', () => {
  const original = chromeRecording()
  const normalized = normalizeWebmOpus(original)!.bytes

  it('are repaired on first play, answering the very range asked for', async () => {
    await storeOldTake(original, 'audio/webm', null)

    const probe = await fetchAudio('bytes=0-1')
    expect(probe.status).toBe(206)
    expect(probe.headers.get('content-range')).toBe(
      `bytes 0-1/${normalized.byteLength}`,
    )
    expect(probe.headers.get('content-length')).toBe('2')
    expect(probe.headers.get('etag')).toBe('"v2"')
    expect(await bytesOf(probe)).toEqual(normalized.slice(0, 2))

    const stored = r2.objects.get(audioKey)!
    expect(stored.bytes).toEqual(normalized)
    expect(stored.customMetadata[PLAYBACK_METADATA_KEY]).toBeDefined()
    expect(stored.httpMetadata.contentType).toBe('audio/webm')
    expect(await takeRow()).toEqual({
      size_bytes: normalized.byteLength,
      duration_ms: PACKETS * 60,
    })
  })

  it('then stream straight from R2 without being rewritten again', async () => {
    await storeOldTake(original, 'audio/webm', 15_321)
    await (await fetchAudio()).arrayBuffer()
    const writesAfterRepair = r2.writes()

    const whole = await fetchAudio()
    expect(whole.status).toBe(200)
    expect(whole.headers.get('content-length')).toBe(`${normalized.byteLength}`)
    expect(await bytesOf(whole)).toEqual(normalized)

    const tail = await fetchAudio(`bytes=${normalized.byteLength - 10}-`)
    expect(tail.status).toBe(206)
    expect(await bytesOf(tail)).toEqual(normalized.slice(-10))

    expect(r2.writes()).toBe(writesAfterRepair)
    // A duration already on record is kept.
    expect((await takeRow())?.duration_ms).toBe(15_321)
  })

  it('still play when D1 lags behind the bytes in R2', async () => {
    await storeOldTake(original, 'audio/webm', null)
    await (await fetchAudio()).arrayBuffer()
    await sqlite
      .prepare('UPDATE takes SET size_bytes = ? WHERE id = ?')
      .bind(original.byteLength, takeId)
      .run()

    const tail = await fetchAudio(`bytes=${normalized.byteLength - 4}-`)
    expect(tail.status).toBe(206)
    expect(tail.headers.get('content-range')).toBe(
      `bytes ${normalized.byteLength - 4}-${normalized.byteLength - 1}/${normalized.byteLength}`,
    )
    expect(await bytesOf(tail)).toEqual(normalized.slice(-4))
  })
})

describe('audio the rewrite does not apply to', () => {
  it('is served untouched and never written back', async () => {
    const wav = Uint8Array.from({ length: 64 }, (_, index) => index)
    await storeOldTake(wav, 'audio/wav', 1_000)

    const response = await fetchAudio('bytes=10-19')
    expect(response.status).toBe(206)
    expect(await bytesOf(response)).toEqual(wav.slice(10, 20))
    expect(r2.writes()).toBe(1)
  })

  it('is marked after one look when it is WebM this cannot read', async () => {
    const vorbis = chromeRecording({ codec: 'A_VORBIS' })
    await storeOldTake(vorbis, 'audio/webm', 1_000)

    expect(await bytesOf(await fetchAudio())).toEqual(vorbis)
    expect(await bytesOf(await fetchAudio())).toEqual(vorbis)
    expect(r2.writes()).toBe(2)
    expect(r2.objects.get(audioKey)!.bytes).toEqual(vorbis)
  })
})

describe('new takes', () => {
  const addTake = (audio: Uint8Array, maybeDurationMs: Option.Option<number>) =>
    Effect.runPromise(
      Studio.addTake({
        maybeSongId: Option.none(),
        maybeTitle: Option.some('Ghosts'),
        mimeType: 'audio/webm;codecs=opus',
        audio,
        source: 'Recording',
        maybeDurationMs,
        maybeLabel: Option.none(),
      }).pipe(
        Effect.provide(
          Store.layer.pipe(
            Layer.provideMerge(Env.layer(env)),
            Layer.provideMerge(D1Client.layer({ db: env.DB })),
          ),
        ),
      ),
    )

  it('are stored rewritten, with the size and length they really have', async () => {
    const original = chromeRecording()
    const normalized = normalizeWebmOpus(original)!.bytes
    const { take, song } = await addTake(original, Option.none())

    expect(take.sizeBytes).toBe(normalized.byteLength)
    expect(take.maybeDurationMs).toEqual(Option.some(PACKETS * 60))
    const stored = r2.objects.get(`takes/${song.id}/${take.id}`)!
    expect(stored.bytes).toEqual(normalized)
    expect(stored.customMetadata[PLAYBACK_METADATA_KEY]).toBeDefined()
  })

  it('keep the length the recorder measured', async () => {
    const { take } = await addTake(chromeRecording(), Option.some(15_020.6))
    expect(take.maybeDurationMs).toEqual(Option.some(15_021))
  })

  it('rewritten in the browser are stored without the Worker redoing it', async () => {
    const rewritten = normalizeWebmOpus(chromeRecording())!.bytes
    const { take, song } = await addTake(rewritten, Option.none())

    expect(take.maybeDurationMs).toEqual(Option.some(PACKETS * 60))
    const stored = r2.objects.get(`takes/${song.id}/${take.id}`)!
    expect(stored.bytes).toEqual(rewritten)
    expect(stored.customMetadata[PLAYBACK_METADATA_KEY]).toBeDefined()
  })
})
