// How a take leaves the app as a file: its name, its extension, and whether
// its stored format already opens everywhere it is likely to go next (phone
// file managers, Instagram Edits, CapCut, GarageBand, a DAW).
//
// Recordings keep the format the browser captured them in, so playback and
// storage never change: Safari records AAC in MP4 (`.m4a`), Chrome and
// Firefox record Opus in WebM. WebM and Ogg do not import into most phone
// and social apps, so the client converts those to WAV when downloading.

import { Array, Option, String, pipe } from 'effect'

import { formatTakeNumber } from './domain'

export const baseMimeType = (mimeType: string): string =>
  pipe(mimeType, String.split(';'), Array.headNonEmpty, String.trim, value =>
    value.toLowerCase(),
  )

const extensionByMimeType: Record<string, string> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aiff': 'aif',
  'audio/x-aiff': 'aif',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
}

export const fileExtension = (mimeType: string): string => {
  const base = baseMimeType(mimeType)
  return (
    extensionByMimeType[base] ??
    pipe(
      base,
      String.split('/'),
      Array.last,
      Option.map(String.replace(/^x-/, '')),
      Option.filter(subtype => /^[a-z0-9]{1,8}$/.test(subtype)),
      Option.getOrElse(() => 'audio'),
    )
  )
}

// MP3, AAC/M4A and WAV import cleanly on iPhone, Android and desktop apps.
const portableMimeTypes = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/vnd.wave',
  'video/mp4',
])

export const isPortableAudio = (mimeType: string): boolean =>
  portableMimeTypes.has(baseMimeType(mimeType))

const MAX_TITLE_LENGTH = 80

// NOTE: Strips what Windows, macOS, iOS and Android refuse in file names and
// what would break a Content-Disposition header.
const cleanFileNamePart = (text: string): string =>
  pipe(
    text,
    // oxlint-disable-next-line no-control-regex
    String.replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/g, ' '),
    String.replace(/\s+/g, ' '),
    String.trim,
    String.replace(/^\.+/, ''),
    String.trim,
  )

export interface TakeFileNameParts {
  readonly songTitle: string
  readonly takeNumber: number
  readonly maybeLabel: Option.Option<string>
}

// `Song Title - TK 03 (label).ext`
export const takeFileName = (
  parts: TakeFileNameParts,
  extension: string,
): string => {
  const title = String.trim(
    cleanFileNamePart(parts.songTitle).slice(0, MAX_TITLE_LENGTH),
  )
  const label = pipe(
    parts.maybeLabel,
    Option.map(cleanFileNamePart),
    Option.filter(String.isNonEmpty),
    Option.match({
      onNone: () => '',
      onSome: text => ` (${String.trim(text.slice(0, MAX_TITLE_LENGTH))})`,
    }),
  )
  const stem = `${String.isNonEmpty(title) ? title : 'Untitled'} - ${formatTakeNumber(parts.takeNumber)}${label}`
  return `${stem}.${extension}`
}
