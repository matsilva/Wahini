// The band page end to end, through the real Worker on an in-memory D1 and
// R2: the profile's bio and links, the photo, the home page's link preview,
// the fan export and the www redirect.

import { Effect } from 'effect'
import { beforeEach, describe, expect, it } from 'vitest'

import { sha256 } from './crypto'
import { type WorkerEnv } from './env'
import worker, { makeHandler } from './index'
import { fakeD1, fakeR2 } from './testDoubles'

const origin = 'https://takes.wrens.workers.dev'

const SHELL = `<!doctype html>
<html lang="en">
  <head>
    <meta name="description" content="Capture song ideas in the field." />
    <title>Audetic Takes</title>
  </head>
  <body><div id="root"></div></body>
</html>`

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9])

let env: WorkerEnv
let r2: ReturnType<typeof fakeR2>
let handler: ReturnType<typeof makeHandler>

const makeEnv = (overrides: Partial<WorkerEnv> = {}): WorkerEnv => ({
  ASSETS: { fetch: async () => new Response(SHELL) },
  DB: fakeD1(),
  AUDIO: r2.bucket,
  ARTIST_USERNAME: 'artist',
  ARTIST_PASSWORD: 'secret',
  ARTIST_NAME: 'The Wrens',
  ...overrides,
})

const request = (
  path: string,
  init: RequestInit & { readonly signedIn?: boolean } = {},
) => {
  const headers = new Headers(init.headers)
  if (init.signedIn !== false) {
    headers.set('authorization', `Bearer ${AGENT_KEY}`)
  }
  return handler(new Request(`${origin}${path}`, { ...init, headers }))
}

const json = (body: unknown): RequestInit => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// NOTE: Requests act as the artist with an agent key, the way agents do.
// (Signing in with the password needs a Workers-only crypto call.)
const AGENT_KEY = 'aud_test-key'

const addAgentKey = async (db: D1Database) => {
  const tokenHash = await Effect.runPromise(sha256(AGENT_KEY))
  await db
    .prepare(
      `INSERT INTO agent_keys (id, name, prefix, token_hash, created_at)
       VALUES ('key-1', 'Test', 'aud_test', ?, 0)`,
    )
    .bind(tokenHash)
    .run()
}

const catalogProfile = async () => {
  const response = await request('/api/catalog', { signedIn: false })
  const body: { profile: Record<string, unknown> } = await response.json()
  return body.profile
}

const putPhoto = (bytes: Uint8Array, contentType = 'image/jpeg') =>
  request('/api/profile/photo', {
    method: 'PUT',
    headers: { 'content-type': contentType },
    body: bytes,
  })

const photoKeys = () =>
  [...r2.objects.keys()].filter(key => key.startsWith('photos/'))

beforeEach(async () => {
  r2 = fakeR2()
  env = makeEnv()
  handler = makeHandler(env)
  await addAgentKey(env.DB)
})

describe('profile', () => {
  it('starts empty, with the deploy’s artist name', async () => {
    expect(await catalogProfile()).toEqual({
      name: 'The Wrens',
      tagline: '',
      bio: '',
      links: [],
      maybePhotoUrl: null,
    })
  })

  it('saves a bio and cleaned-up links', async () => {
    const response = await request(
      '/api/profile',
      json({
        name: 'The Wrens',
        tagline: 'Songs from the porch',
        bio: '  Three friends and a van.\nSince 2019.  ',
        links: [
          { label: '', url: 'instagram.com/wrens' },
          { label: '', url: '' },
          { label: 'Booking', url: 'book@wrens.example' },
        ],
      }),
    )
    expect(response.status).toBe(200)
    expect(await catalogProfile()).toEqual({
      name: 'The Wrens',
      tagline: 'Songs from the porch',
      bio: 'Three friends and a van.\nSince 2019.',
      links: [
        { label: '', url: 'https://instagram.com/wrens' },
        { label: 'Booking', url: 'mailto:book@wrens.example' },
      ],
      maybePhotoUrl: null,
    })
  })

  it('keeps the bio and links when a save leaves them out', async () => {
    await request(
      '/api/profile',
      json({
        name: 'The Wrens',
        tagline: '',
        bio: 'Bio',
        links: [{ label: '', url: 'https://wrens.example' }],
      }),
    )
    await request('/api/profile', json({ name: 'Wrens', tagline: 'New' }))
    expect(await catalogProfile()).toMatchObject({
      name: 'Wrens',
      tagline: 'New',
      bio: 'Bio',
      links: [{ label: '', url: 'https://wrens.example/' }],
    })
  })

  it('refuses links a browser should not open, and says which', async () => {
    const response = await request(
      '/api/profile',
      json({
        name: 'The Wrens',
        tagline: '',
        links: [{ label: 'x', url: 'javascript:alert(1)' }],
      }),
    )
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({
      message: 'Link 1 (“javascript:alert(1)”) isn’t a web or email address.',
    })
  })

  it('refuses a bio that is too long', async () => {
    const response = await request(
      '/api/profile',
      json({ name: 'The Wrens', tagline: '', bio: 'x'.repeat(1001) }),
    )
    expect(response.status).toBe(422)
  })
})

describe('photo', () => {
  it('is uploaded by the artist and served to anyone, cached for good', async () => {
    const response = await putPhoto(JPEG)
    expect(response.status).toBe(200)
    const profile: { maybePhotoUrl: string; name: string } =
      await response.json()
    expect(profile.name).toBe('The Wrens')
    expect(profile.maybePhotoUrl).toMatch(/^\/api\/photos\/[0-9a-f-]+$/)

    const photo = await request(profile.maybePhotoUrl, { signedIn: false })
    expect(photo.status).toBe(200)
    expect(photo.headers.get('content-type')).toBe('image/jpeg')
    expect(photo.headers.get('cache-control')).toContain('immutable')
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(JPEG)
    expect((await catalogProfile())['maybePhotoUrl']).toBe(
      profile.maybePhotoUrl,
    )
  })

  it('reads the type from the file, not the header', async () => {
    const response = await putPhoto(PNG, 'image/jpeg')
    const { maybePhotoUrl }: { maybePhotoUrl: string } = await response.json()
    const photo = await request(maybePhotoUrl, { signedIn: false })
    expect(photo.headers.get('content-type')).toBe('image/png')
  })

  it('replaces the old photo, which is deleted', async () => {
    await putPhoto(JPEG)
    const [first] = photoKeys()
    await putPhoto(PNG)
    expect(photoKeys()).toHaveLength(1)
    expect(photoKeys()).not.toContain(first)
  })

  it('can be removed', async () => {
    await putPhoto(JPEG)
    const response = await request('/api/profile/photo', { method: 'DELETE' })
    expect(response.status).toBe(200)
    expect((await catalogProfile())['maybePhotoUrl']).toBeNull()
    expect(photoKeys()).toEqual([])
  })

  it('refuses files that are not images, and visitors', async () => {
    expect(
      (await putPhoto(new TextEncoder().encode('<svg></svg>'), 'image/svg+xml'))
        .status,
    ).toBe(415)
    expect((await putPhoto(new Uint8Array())).status).toBe(400)
    const visitor = await request('/api/profile/photo', {
      method: 'PUT',
      headers: { 'content-type': 'image/jpeg' },
      body: JPEG,
      signedIn: false,
    })
    expect(visitor.status).toBe(401)
    expect(photoKeys()).toEqual([])
  })

  it('is not found once gone', async () => {
    const response = await request('/api/photos/nope', { signedIn: false })
    expect(response.status).toBe(404)
  })
})

describe('home page', () => {
  it('carries the artist’s link preview', async () => {
    await request(
      '/api/profile',
      json({ name: 'The Wrens', tagline: 'Songs from the porch' }),
    )
    await putPhoto(JPEG)
    const html = await (await request('/', { signedIn: false })).text()
    expect(html).toContain('<title>The Wrens</title>')
    expect(html).not.toContain('Audetic Takes')
    expect(html).toContain(
      '<meta property="og:description" content="Songs from the porch" />',
    )
    expect(html).toMatch(
      /<meta property="og:image" content="https?:\/\/[^"/]+\/api\/photos\/[0-9a-f-]+" \/>/,
    )
    expect(html).toContain(
      '<meta name="twitter:card" content="summary_large_image" />',
    )
  })

  it('names the artist’s own domain when one is set', async () => {
    handler = makeHandler(makeEnv({ SITE_DOMAIN: 'wrens.example' }))
    const html = await (await handler(new Request(`${origin}/`))).text()
    expect(html).toContain(
      '<link rel="canonical" href="https://wrens.example/" />',
    )
    expect(html).toContain(
      '<meta property="og:url" content="https://wrens.example/" />',
    )
  })
})

describe('fan export', () => {
  it('downloads the fan list as CSV for the artist only', async () => {
    const joined = await handler(
      new Request(`${origin}/api/fans`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: 'kai',
          fullName: 'Kai Makoa',
          email: 'kai@example.com',
          password: 'long enough password',
          maybePhone: null,
          maybeMailingAddress: null,
        }),
      }),
    )
    expect(joined.status).toBe(200)

    const response = await request('/api/fans.csv')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/csv')
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="the-wrens-fans-\d{4}-\d{2}-\d{2}\.csv"$/,
    )
    const csv = await response.text()
    expect(csv).toContain('kai@example.com,Kai Makoa,Kai,Makoa,kai,')

    expect((await request('/api/fans.csv', { signedIn: false })).status).toBe(
      401,
    )
  })
})

describe('www', () => {
  const fetchVia = (url: string, overrides: Partial<WorkerEnv>) =>
    worker.fetch(new Request(url), makeEnv(overrides))

  it('redirects to the bare domain, keeping the path', async () => {
    const response = await fetchVia(
      'https://www.wrens.example/listen/abc?ref=ig',
      { SITE_DOMAIN: 'wrens.example' },
    )
    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(
      'https://wrens.example/listen/abc?ref=ig',
    )
  })

  it('is served as it is without a domain setting', async () => {
    const response = await fetchVia('https://www.wrens.example/signin', {})
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(SHELL)
  })
})
