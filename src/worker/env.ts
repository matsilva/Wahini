import { Context, Layer } from 'effect'

interface AssetsBinding {
  readonly fetch: (request: Request) => Promise<Response>
}

export interface WorkerEnv {
  readonly ASSETS: AssetsBinding
  readonly DB: D1Database
  readonly AUDIO: R2Bucket
  readonly ARTIST_USERNAME: string
  readonly ARTIST_PASSWORD: string
  readonly ARTIST_NAME: string
  // NOTE: The artist's own domain, such as "example.com", or empty. See
  // ../shared/siteDomain.ts.
  readonly SITE_DOMAIN?: string
}

export class Env extends Context.Service<Env, WorkerEnv>()(
  'audetic-takes/worker/Env',
) {
  static readonly layer = (env: WorkerEnv) => Layer.succeed(Env, env)
}
