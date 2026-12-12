// Fills a local dev app with sample music: 3 albums and 38 songs, with takes
// (generated audio), lyrics and a mix of release states, so every screen can
// be seen with a realistic catalog.
//
// Usage (with `bun run dev` running):
//   bun scripts/seed-sample-data.ts [baseUrl]
// Signs in with ARTIST_USERNAME / ARTIST_PASSWORD from .env. Refuses anything
// but localhost unless SEED_ALLOW_REMOTE=1, so it never fills a live app by
// accident.

const baseUrl = (process.argv[2] ?? 'http://localhost:1337').replace(/\/$/, '')
const isLocal = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(baseUrl)
if (!isLocal && process.env.SEED_ALLOW_REMOTE !== '1') {
  console.error(
    `Refusing to seed ${baseUrl}: not localhost. Set SEED_ALLOW_REMOTE=1 to override.`,
  )
  process.exit(1)
}

const username = process.env.ARTIST_USERNAME ?? 'band'
const password = process.env.ARTIST_PASSWORD ?? 'local-dev-password'

type Status = 'Private' | 'Shadow' | 'Released'
interface SampleSong {
  readonly title: string
  readonly status: Status
  readonly takes: number
  readonly lyrics?: string
}
interface SampleAlbum {
  readonly title: string
  readonly songs: ReadonlyArray<SampleSong>
}

const verse = (title: string, n: number): string =>
  [
    `[Verse 1]`,
    `Woke up early, ${title.toLowerCase()} on my mind`,
    `Coffee on the dashboard, leaving town behind`,
    ``,
    `[Chorus]`,
    `Oh, ${title}`,
    `Sing it till the morning comes`,
    ``,
    `[Verse 2]`,
    `Line ${n}: the radio hums a song I used to know`,
    `Every mile marker says I still have miles to go`,
  ].join('\n')

const song = (
  title: string,
  status: Status,
  takes: number,
  withLyrics = true,
): SampleSong => ({
  title,
  status,
  takes,
  ...(withLyrics ? { lyrics: verse(title, takes) } : {}),
})

// 12 + 14 + 12 = 38 songs. The first album is fully out, the second is being
// released track by track (teasers), the third is still in the workshop.
const albums: ReadonlyArray<SampleAlbum> = [
  {
    title: 'Low Tide Hymns',
    songs: [
      song('Harbor Lights', 'Released', 3),
      song('Salt in the Wires', 'Released', 2),
      song('Undertow', 'Released', 1),
      song('Gulls Over Route 9', 'Released', 2),
      song('Kelp Forest', 'Released', 1, false),
      song('Breakwater', 'Released', 3),
      song('Fog Horn Lullaby', 'Released', 1),
      song('Driftwood Choir', 'Released', 2),
      song('Lighthouse Keeper', 'Released', 1),
      song('Ebb', 'Released', 1, false),
      song('Sea Glass Heart', 'Released', 2),
      song('Last Ferry Home', 'Released', 4),
    ],
  },
  {
    title: 'Static Bloom',
    songs: [
      song('Cathode Garden', 'Released', 2),
      song('Signal to Noise', 'Released', 3),
      song('Antenna Season', 'Released', 1),
      song('Tape Hiss Romance', 'Released', 2),
      song('Night Bus Radio', 'Released', 1),
      song('Pilot Light', 'Shadow', 2),
      song('Dial Tone Blues', 'Shadow', 1),
      song('Neon Moth', 'Shadow', 3),
      song('Interference', 'Shadow', 1, false),
      song('Overpass Echo', 'Shadow', 1),
      song('Fluorescent Hum', 'Private', 2),
      song('Voltage Waltz', 'Private', 1),
      song('Snow on Channel 3', 'Private', 1, false),
      song('Bloom', 'Private', 2),
    ],
  },
  {
    title: 'Field Notes Vol. 2',
    songs: [
      song('Porch Swing Demo', 'Private', 4),
      song('Untitled in D', 'Private', 1, false),
      song('Two Chords and a Dog', 'Private', 2),
      song('Gravel Road Hymn', 'Private', 3),
      song('Barn Owl', 'Private', 1),
      song('Kitchen Table Take', 'Private', 2, false),
      song('Mud Season', 'Private', 1),
      song('Sunday Engine', 'Private', 2),
      song('Clothesline', 'Private', 1, false),
      song('Creek Bed', 'Private', 3),
      song('Hay Bale Waltz', 'Private', 1),
      song('Rust and Clover', 'Private', 2),
    ],
  },
]

// AUDIO
// A short 8 kHz, 8-bit mono WAV: a simple two-note chord with a fade, so each
// take is audible, small, and a little different from the others.
const SAMPLE_RATE = 8000

const makeWav = (seconds: number, rootHz: number): Uint8Array => {
  const samples = Math.round(seconds * SAMPLE_RATE)
  const buffer = new Uint8Array(44 + samples)
  const view = new DataView(buffer.buffer)
  const writeText = (offset: number, text: string) =>
    [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  writeText(0, 'RIFF')
  view.setUint32(4, 36 + samples, true)
  writeText(8, 'WAVE')
  writeText(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, SAMPLE_RATE, true)
  view.setUint32(28, SAMPLE_RATE, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  writeText(36, 'data')
  view.setUint32(40, samples, true)
  for (let i = 0; i < samples; i++) {
    const t = i / SAMPLE_RATE
    const fade = Math.min(1, t * 4, (seconds - t) * 2)
    const pulse = 0.6 + 0.4 * Math.sin(2 * Math.PI * 1.5 * t)
    const value =
      (Math.sin(2 * Math.PI * rootHz * t) +
        0.6 * Math.sin(2 * Math.PI * rootHz * 1.5 * t)) *
      0.3 *
      fade *
      pulse
    buffer[44 + i] = Math.max(0, Math.min(255, Math.round(128 + value * 127)))
  }
  return buffer
}

// HTTP

let cookie = ''

const api = async (
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> => {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      origin: baseUrl,
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const setCookie = response.headers.get('set-cookie')
  if (setCookie) {
    cookie = setCookie.split(';')[0] ?? ''
  }
  if (!response.ok) {
    throw new Error(
      `${method} ${path} → ${response.status} ${await response.text()}`,
    )
  }
  const text = await response.text()
  return text === '' ? undefined : JSON.parse(text)
}

const uploadTake = async (
  query: string,
  seconds: number,
  rootHz: number,
): Promise<{ song: { id: string }; take: { id: string } }> => {
  const response = await fetch(
    `${baseUrl}/api/takes?${query}&source=Upload&durationMs=${seconds * 1000}`,
    {
      method: 'POST',
      headers: { 'content-type': 'audio/wav', origin: baseUrl, cookie },
      body: makeWav(seconds, rootHz),
    },
  )
  if (!response.ok) {
    throw new Error(`upload → ${response.status} ${await response.text()}`)
  }
  return (await response.json()) as {
    song: { id: string }
    take: { id: string }
  }
}

// SEED

await api('POST', '/api/session', { username, password })

const notes = [196, 220, 247, 262, 294, 330, 349, 392]
let songIndex = 0

for (const album of albums) {
  const created = (await api('POST', '/api/albums', {
    title: album.title,
  })) as { id: string }
  for (const sample of album.songs) {
    songIndex++
    const rootHz = notes[songIndex % notes.length] ?? 220
    const seconds = 20 + ((songIndex * 7) % 40)
    const first = await uploadTake(
      `title=${encodeURIComponent(sample.title)}`,
      seconds,
      rootHz,
    )
    let primaryTakeId = first.take.id
    for (let take = 2; take <= sample.takes; take++) {
      const next = await uploadTake(
        `songId=${encodeURIComponent(first.song.id)}&label=${encodeURIComponent(`Take ${take}`)}`,
        seconds + take * 3,
        rootHz * (take % 2 === 0 ? 1.125 : 1),
      )
      // The latest take of a multi-take song becomes the primary one.
      primaryTakeId = next.take.id
    }
    if (sample.lyrics !== undefined) {
      await api('POST', `/api/songs/${first.song.id}/lyrics`, {
        body: sample.lyrics,
      })
    }
    await api('PATCH', `/api/songs/${first.song.id}`, {
      status: sample.status,
      maybeAlbumId: created.id,
      primaryTakeId,
    })
    console.log(
      `${String(songIndex).padStart(2, '0')} ${album.title} · ${sample.title} (${sample.status}, ${sample.takes} take${sample.takes === 1 ? '' : 's'})`,
    )
  }
}

console.log(
  `Seeded ${albums.length} albums and ${songIndex} songs into ${baseUrl}.`,
)
