import { Option } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  baseMimeType,
  fileExtension,
  isPortableAudio,
  takeFileName,
} from './takeFile'

describe('take files', () => {
  it('names a take after its song, number and label', () => {
    expect(
      takeFileName(
        {
          songTitle: 'Ghosts in the Snow',
          takeNumber: 3,
          maybeLabel: Option.some('acoustic'),
        },
        'wav',
      ),
    ).toBe('Ghosts in the Snow - TK 03 (acoustic).wav')
    expect(
      takeFileName(
        { songTitle: 'Café', takeNumber: 12, maybeLabel: Option.some('  ') },
        'm4a',
      ),
    ).toBe('Café - TK 12.m4a')
  })

  it('keeps names that every phone and desktop accepts', () => {
    expect(
      takeFileName(
        {
          songTitle: '../AC/DC: "Live"?\n',
          takeNumber: 1,
          maybeLabel: Option.some('a|b'),
        },
        'mp3',
      ),
    ).toBe('AC DC Live - TK 01 (a b).mp3')
    expect(
      takeFileName(
        { songTitle: ' / ', takeNumber: 1, maybeLabel: Option.none() },
        'mp3',
      ),
    ).toBe('Untitled - TK 01.mp3')
    expect(
      takeFileName(
        {
          songTitle: 'x'.repeat(200),
          takeNumber: 1,
          maybeLabel: Option.none(),
        },
        'wav',
      ),
    ).toBe(`${'x'.repeat(80)} - TK 01.wav`)
  })

  it('picks an extension from the stored type', () => {
    expect(baseMimeType('Audio/WebM; codecs=opus')).toBe('audio/webm')
    expect(fileExtension('audio/webm;codecs=opus')).toBe('webm')
    expect(fileExtension('audio/mp4')).toBe('m4a')
    expect(fileExtension('audio/mpeg')).toBe('mp3')
    expect(fileExtension('audio/x-wav')).toBe('wav')
    expect(fileExtension('audio/x-caf')).toBe('caf')
    expect(fileExtension('audio/something+weird')).toBe('audio')
  })

  it('converts only formats that phone and social apps do not import', () => {
    expect(isPortableAudio('audio/mp4')).toBe(true)
    expect(isPortableAudio('audio/mpeg')).toBe(true)
    expect(isPortableAudio('audio/wav')).toBe(true)
    expect(isPortableAudio('audio/webm;codecs=opus')).toBe(false)
    expect(isPortableAudio('audio/ogg')).toBe(false)
    expect(isPortableAudio('video/webm')).toBe(false)
  })
})
