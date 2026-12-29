// The artist's own domain (SITE_DOMAIN, optional): the bare hostname their
// public page lives at, such as "example.com". Read by alchemy.run.ts at
// deploy time and by the Worker on every request. With none set, the app
// answers on whatever address it was reached at, as before.

const HOSTNAME_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/

export type SiteDomain =
  | { readonly _tag: 'None' }
  | { readonly _tag: 'Domain'; readonly hostname: string }
  | { readonly _tag: 'Invalid'; readonly input: string }

// Forgiving about how it is written: "https://www.Example.com/" is
// "example.com". A leading "www." is dropped, because www redirects to the
// bare domain.
export const parseSiteDomain = (input: string | undefined): SiteDomain => {
  const trimmed = (input ?? '').trim().toLowerCase()
  if (trimmed === '') {
    return { _tag: 'None' }
  }
  const hostname = trimmed
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '')
    .replace(/^www\./, '')
  return HOSTNAME_PATTERN.test(hostname)
    ? { _tag: 'Domain', hostname }
    : { _tag: 'Invalid', input: trimmed }
}

export const siteDomainHostname = (
  input: string | undefined,
): string | null => {
  const parsed = parseSiteDomain(input)
  return parsed._tag === 'Domain' ? parsed.hostname : null
}

// Where a request to `url` should go instead, when it came in on the www
// name of the artist's domain: the same path on the bare domain. Null when
// it should be served where it is.
export const wwwRedirectTarget = (
  url: URL,
  siteHostname: string | null,
): string | null =>
  siteHostname !== null && url.hostname === `www.${siteHostname}`
    ? `https://${siteHostname}${url.pathname}${url.search}`
    : null

// The origin public links and link previews should name: the artist's domain
// when there is one, else the origin the request came in on.
export const canonicalOrigin = (
  requestOrigin: string,
  siteHostname: string | null,
): string => (siteHostname === null ? requestOrigin : `https://${siteHostname}`)

// The paths the Worker sees before static assets are tried (Cloudflare's
// run_worker_first). `/` is the public page and /listen/* a song's page,
// which get link preview tags. With a domain set, every page load but the
// built assets reaches the Worker, so www can redirect.
// NOTE: Cloudflare refuses a rule that another rule already covers, such as
// `/` next to `/*`.
export const workerFirstRoutes = (
  siteHostname: string | null,
): ReadonlyArray<string> =>
  siteHostname === null
    ? ['/', '/api/*', '/mcp', '/llms.txt', '/listen/*']
    : ['/*', '!/assets/*']
