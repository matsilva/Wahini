import * as Alchemy from 'alchemy'
import { Config } from 'effect'
import * as Effect from 'effect/Effect'

import * as Cloudflare from '@alchemy.run/cloudflare'

// One self-contained deployment per artist or band: a D1 database for the
// catalog, an R2 bucket for audio, and one Worker that serves the PWA and the
// /api routes from the same origin.

export const Database = Cloudflare.D1.Database('Database', {
  migrations: './migrations',
})

export const Audio = Cloudflare.R2.Bucket('Audio')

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
      },
      // Keep every request and error in Workers Logs, so `bun run logs` (and
      // an agent asked to "check Cloudflare for errors") can read them later.
      // Workers Issues groups recurring failures in the dashboard.
      observability: {
        enabled: true,
        headSamplingRate: 1,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        issues: { enabled: true },
      },
      // NOTE: /listen/* is the public page opened on one song; the Worker adds
      // that song's link preview tags to the app's page.
      assets: {
        runWorkerFirst: ['/api/*', '/mcp', '/llms.txt', '/listen/*'],
      },
    })

    return { url: site.url.as<string>() }
  }),
)
