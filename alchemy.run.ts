import * as Alchemy from 'alchemy'
import { Config } from 'effect'
import * as Effect from 'effect/Effect'

import * as Cloudflare from '@alchemy.run/cloudflare'

import { parseSiteDomain } from './src/shared/siteDomain.ts'

// One self-contained deployment per artist or band: a D1 database for the
// catalog, an R2 bucket for audio, and one Worker that serves the PWA and the
// /api routes from the same origin.

export const Database = Cloudflare.D1.Database('Database', {
  migrations: './migrations',
})

export const Audio = Cloudflare.R2.Bucket('Audio')

// The artist's own domain, such as "example.com" (optional, empty by
// default). Attach it, and its www name, to the Worker once as custom domains
// in the Cloudflare dashboard (README, "Use your own domain"). With it set,
// link previews and shared links name it, and www redirects to it.
const siteHostname = Effect.gen(function* () {
  const parsed = parseSiteDomain(
    yield* Config.String('SITE_DOMAIN').pipe(Config.withDefault('')),
  )
  if (parsed._tag === 'Invalid') {
    return yield* Effect.die(
      new Error(
        `SITE_DOMAIN "${parsed.input}" is not a domain name. Set it to your bare domain, such as example.com, or leave it empty.`,
      ),
    )
  }
  return parsed._tag === 'Domain' ? parsed.hostname : ''
})

export default Alchemy.Stack(
  'AudeticTakes',
  {
    providers: Cloudflare.providers(),
    // NOTE: `bun run dev` keeps state on disk so local development needs no
    // Cloudflare account; deploys keep state in Cloudflare so any machine can
    // redeploy the same stack.
    state:
      process.env.AUDETIC_LOCAL_STATE === '1'
        ? Alchemy.localState()
        : Cloudflare.state(),
  },
  Effect.gen(function* () {
    const database = yield* Database
    const audio = yield* Audio
    const siteDomain = yield* siteHostname

    const site = yield* Cloudflare.Website.Foldkit('Takes', {
      main: 'src/worker/index.ts',
      env: {
        DB: database,
        AUDIO: audio,
        ARTIST_NAME: Config.String('ARTIST_NAME').pipe(
          Config.withDefault('My Band'),
        ),
        ARTIST_USERNAME: Config.String('ARTIST_USERNAME'),
        ARTIST_PASSWORD: Config.Redacted('ARTIST_PASSWORD'),
        SITE_DOMAIN: siteDomain,
      },
      // NOTE: No `domain` here, on purpose: Alchemy then leaves the Worker's
      // custom domains exactly as they are, so a deploy can never detach the
      // artist's domain. Managing them would also need zone permissions the
      // deploy token doesn't have.
      // Keep every request and error in Workers Logs, so `bun run logs` (and
      // an agent asked to "check Cloudflare for errors") can read them later.
      // Workers Issues groups recurring failures in the dashboard.
      observability: {
        enabled: true,
        headSamplingRate: 1,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        issues: { enabled: true },
      },
      // NOTE: `/` is the public page and /listen/* the public page opened on
      // one song; the Worker adds the artist's or the song's link preview
      // tags to the app's page. With a domain set, every page load reaches
      // the Worker (built assets excepted), so www can redirect.
      assets: {
        runWorkerFirst:
          siteDomain === ''
            ? ['/', '/api/*', '/mcp', '/llms.txt', '/listen/*']
            : ['/', '/*', '!/assets/*'],
      },
    })

    return { url: site.url.as<string>() }
  }),
)
