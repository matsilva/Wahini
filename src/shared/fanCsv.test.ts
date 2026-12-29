import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { type Fan, FanId } from './domain'
import { fansCsvFileName, fansToCsv } from './fanCsv'

const joined = Date.UTC(2026, 11, 20, 18, 30)

const fan = (overrides: Partial<Fan>): Fan => ({
  id: FanId.make('fan-1'),
  username: 'kai',
  fullName: 'Kai Makoa',
  email: 'kai@example.com',
  maybePhone: Option.none(),
  maybeMailingAddress: Option.none(),
  createdAt: joined,
  ...overrides,
})

const rows = (csv: string) => csv.replace(/^\uFEFF/, '').split('\r\n')

describe('fansToCsv', () => {
  it('writes a header and one row per fan', () => {
    const csv = fansToCsv([
      fan({
        maybePhone: Option.some('+1 (808) 555-0100'),
        maybeMailingAddress: Option.some({
          line1: '1 Beach Rd',
          line2: '',
          city: 'Hilo',
          region: 'HI',
          postalCode: '96720',
          country: 'US',
        }),
      }),
    ])
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(rows(csv)).toEqual([
      'Email,Full name,First name,Last name,Username,Phone,Address line 1,Address line 2,City,Region,Postal code,Country,Joined',
      'kai@example.com,Kai Makoa,Kai,Makoa,kai,+1 (808) 555-0100,1 Beach Rd,,Hilo,HI,96720,US,2026-12-20',
      '',
    ])
  })

  it('quotes commas, quotes and line breaks', () => {
    const [, row] = rows(
      fansToCsv([
        fan({
          fullName: 'Lani "Kai", Jr.',
          maybeMailingAddress: Option.some({
            line1: 'Apt 2\nBack house',
            line2: '',
            city: '',
            region: '',
            postalCode: '',
            country: '',
          }),
        }),
      ]),
    )
    expect(row).toBe(
      'kai@example.com,"Lani ""Kai"", Jr.",Lani,"""Kai"", Jr.",kai,,"Apt 2\nBack house",,,,,,2026-12-20',
    )
  })

  it('keeps spreadsheets from running what fans typed as formulas', () => {
    const [, row] = rows(
      fansToCsv([fan({ fullName: '=HYPERLINK("x")', username: '@kai' })]),
    )
    expect(row).toContain(`"'=HYPERLINK(""x"")"`)
    expect(row).toContain(",'@kai,")
  })

  it('writes just the header when there are no fans', () => {
    expect(rows(fansToCsv([]))).toHaveLength(2)
  })
})

describe('fansCsvFileName', () => {
  it('names the file after the artist and the day', () => {
    expect(fansCsvFileName('Wahini', joined)).toBe('wahini-fans-2026-12-20.csv')
    expect(fansCsvFileName('Ada & The “Wrens”', joined)).toBe(
      'ada-the-wrens-fans-2026-12-20.csv',
    )
    expect(fansCsvFileName('東京', joined)).toBe('fans-2026-12-20.csv')
  })
})
