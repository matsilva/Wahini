// The fan list as CSV (RFC 4180), for importing into a mailing tool such as
// Mailchimp or Buttondown, or opening in a spreadsheet.

import { Array, Option } from 'effect'

import { type Fan } from './domain'

const HEADER = [
  'Email',
  'Full name',
  'First name',
  'Last name',
  'Username',
  'Phone',
  'Address line 1',
  'Address line 2',
  'City',
  'Region',
  'Postal code',
  'Country',
  'Joined',
]

const PHONE_PATTERN = /^\+[\d\s().-]+$/

// NOTE: Fans type these values themselves. A spreadsheet would run a cell
// that starts with = + - @ (or a tab or carriage return) as a formula, so
// such cells get a leading apostrophe. A phone number written +1 555... is
// left as it is.
const neutralized = (value: string): string =>
  /^[=+\-@\t\r]/.test(value) && !PHONE_PATTERN.test(value) ? `'${value}` : value

const cell = (value: string): string => {
  const safe = neutralized(value)
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

const splitName = (fullName: string): readonly [string, string] => {
  const trimmed = fullName.trim()
  const space = trimmed.indexOf(' ')
  return space === -1
    ? [trimmed, '']
    : [trimmed.slice(0, space), trimmed.slice(space + 1).trim()]
}

const isoDate = (epochMs: number): string =>
  new Date(epochMs).toISOString().slice(0, 10)

const fanRow = (fan: Fan): ReadonlyArray<string> => {
  const [firstName, lastName] = splitName(fan.fullName)
  const address = Option.getOrUndefined(fan.maybeMailingAddress)
  return [
    fan.email,
    fan.fullName,
    firstName,
    lastName,
    fan.username,
    Option.getOrElse(fan.maybePhone, () => ''),
    address?.line1 ?? '',
    address?.line2 ?? '',
    address?.city ?? '',
    address?.region ?? '',
    address?.postalCode ?? '',
    address?.country ?? '',
    isoDate(fan.createdAt),
  ]
}

// NOTE: The byte order mark makes Excel read the file as UTF-8, so names
// with accents survive; mailing tools ignore it.
export const fansToCsv = (fans: ReadonlyArray<Fan>): string =>
  `\uFEFF${Array.join(
    Array.map([HEADER, ...Array.map(fans, fanRow)], row =>
      Array.join(Array.map(row, cell), ','),
    ),
    '\r\n',
  )}\r\n`

const slug = (text: string): string =>
  text
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

// "Wahini" on Dec 28, 2026 → "wahini-fans-2026-12-28.csv".
export const fansCsvFileName = (artistName: string, epochMs: number): string =>
  `${[slug(artistName), 'fans', isoDate(epochMs)].filter(part => part !== '').join('-')}.csv`
