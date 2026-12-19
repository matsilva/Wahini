import { Layer } from 'effect'
import { HttpRouter, HttpServer } from 'effect/http'
import { HttpApiBuilder } from 'effect/http-api'

import { D1Client } from '@effect/sql-d1'

import { AudeticApi, llmsTxtPath, mcpPath, songPagePrefix } from '../shared/api'
import { AgentDocRoutes } from './agentDocs'
import { AudioRoutes } from './audio'
import { isBearerRequest } from './auth'
import { Env, type WorkerEnv } from './env'
import { ApiHandlers } from './handlers'
import { McpRoutes } from './mcp'
import { handleLegacyMcp, isLegacyMcpRequest } from './mcpCompat'
import { SongPageRoutes } from './songPage'
import { Store } from './store'

export const makeHandler = (env: WorkerEnv) => {
  const Services = Store.layer.pipe(
    Layer.provideMerge(Env.layer(env)),
    Layer.provideMerge(D1Client.layer({ db: env.DB })),
  )

  const ApiRoutes = HttpApiBuilder.layer(AudeticApi).pipe(
    Layer.provide(ApiHandlers),
  )

  const App = Layer.mergeAll(
    ApiRoutes,
    AudioRoutes,
    AgentDocRoutes,
    SongPageRoutes,
    McpRoutes(Services),
  ).pipe(
    HttpRouter.provideRequest(Services),
    Layer.provide(HttpServer.layerServices),
  )

  // NOTE: The request logger writes one line per request and the full cause
  // of any failure to the console, which Workers Logs keeps (see
  // alchemy.run.ts `observability`). `bun run logs` reads it back.
  return HttpRouter.toWebHandler(App).handler
}

let cachedHandler: ReturnType<typeof makeHandler> | undefined

const isWorkerPath = (pathname: string): boolean =>
  pathname.startsWith('/api/') ||
  pathname.startsWith(songPagePrefix) ||
  pathname === mcpPath ||
  pathname === llmsTxtPath

// NOTE: Cookie-authenticated writes from another site are refused. Requests
// that carry an agent key in the Authorization header are exempt: auth.ts
// never reads cookies for them, and browsers cannot add that header to a
// cross-site request without a CORS preflight, which this Worker never grants.
const isCrossSiteWrite = (request: Request, url: URL): boolean => {
  if (request.method === 'GET' || request.method === 'HEAD') {
    return false
  }
  if (isBearerRequest(request.headers.get('authorization'))) {
    return false
  }
  const origin = request.headers.get('origin')
  return origin !== null && origin !== url.origin
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url)
    if (!isWorkerPath(url.pathname)) {
      return env.ASSETS.fetch(request)
    }
    if (isCrossSiteWrite(request, url)) {
      return Promise.resolve(
        new Response('Cross-site request refused', { status: 403 }),
      )
    }
    const handler = (cachedHandler ??= makeHandler(env))
    if (url.pathname === mcpPath && isLegacyMcpRequest(request)) {
      return handleLegacyMcp(request, forwarded => handler(forwarded))
    }
    return handler(request)
  },
}
