// The fan list as a CSV file download, for the artist's mailing tool. The
// app's ↓ CSV button links here; agents use the export_fans tool.

import { Effect } from 'effect'
import { HttpRouter, HttpServerResponse } from 'effect/http'

import { fansCsvPath } from '../shared/api'
import { requireArtist } from './auth'
import * as Studio from './studio'

const jsonError = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: message }, { status })

const serveFansCsv = Effect.gen(function* () {
  yield* requireArtist
  const { fileName, csv } = yield* Studio.fansCsv
  return HttpServerResponse.text(csv, {
    contentType: 'text/csv; charset=utf-8',
    headers: {
      'content-disposition': `attachment; filename="${fileName}"`,
      'cache-control': 'no-store',
    },
  })
}).pipe(
  Effect.catchTags({
    NotSignedIn: () => Effect.succeed(jsonError(401, 'Sign in first.')),
    NotAllowed: () => Effect.succeed(jsonError(403, 'Artists only.')),
  }),
)

export const FanExportRoutes = HttpRouter.add('GET', fansCsvPath, serveFansCsv)
