// Cuts an Audetic Takes release from the tip of main, with no human steps.
//
// The Release workflow runs this upstream after CI passes on a push to main.
// It picks the next version, moves the CHANGELOG's Unreleased notes under
// it, sets package.json (which the build shows at the bottom of Setup),
// commits "Release vX.Y.Z" on top of main, tags it, pushes both atomically
// and publishes the GitHub Release that artists' forks pick up.
//
// The next version:
//   - package.json already set higher than the last release (a hand-picked
//     version, such as 1.0.0): that version, as is.
//   - otherwise the last release, bumped by what Unreleased lists: a minor
//     for "Added", "Changed", "Deprecated" or "Removed", else a patch.
// The last release is the newest vX.Y.Z tag, or package.json before any tag.
//
// It never loops: GITHUB_TOKEN pushes start no workflows, and a main that a
// release already contains is left alone (re-running only fills in a
// missing GitHub Release).
//
// Environment:
//   EXPECTED_SHA  the commit CI passed; when main has moved on, skip (the
//                 newer commit's run releases everything)
//   BASE_BRANCH   default main
//   REMOTE        default origin
//   RELEASE_DATE  YYYY-MM-DD, default today (UTC)
//   DRY_RUN=1     print the release instead of pushing it
//
// The last line starting with "RESULT:" is one of: released, superseded,
// already-released.
//
// Run: bun run release

import { execFileSync, spawnSync } from 'node:child_process'
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REMOTE = process.env.REMOTE || 'origin'
const BRANCH = process.env.BASE_BRANCH || 'main'
const EXPECTED_SHA = process.env.EXPECTED_SHA || ''
const DRY_RUN = process.env.DRY_RUN === '1'
const TODAY = process.env.RELEASE_DATE || new Date().toISOString().slice(0, 10)

const BOT = {
  GIT_AUTHOR_NAME: 'github-actions[bot]',
  GIT_AUTHOR_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'github-actions[bot]',
  GIT_COMMITTER_EMAIL: '41898282+github-actions[bot]@users.noreply.github.com',
}

const FALLBACK_NOTES =
  '### Fixed\n\n- Small fixes and improvements behind the scenes.'

// --- git -------------------------------------------------------------------

const git = (args: Array<string>, cwd?: string): string =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...BOT },
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()

const gitOk = (args: Array<string>): boolean =>
  spawnSync('git', args, { stdio: 'ignore' }).status === 0

const log = (message: string) => console.error(message)

const finish = (result: string): never => {
  console.log(`RESULT: ${result}`)
  process.exit(0)
}

// --- versions --------------------------------------------------------------

type Version = readonly [number, number, number]

const parseVersion = (text: string): Version | undefined => {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim())
  return match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : undefined
}

const compareVersions = (a: Version, b: Version): number =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

const formatVersion = (v: Version): string => v.join('.')

// Minor for anything a musician would call new or different, patch for fixes.
const MINOR_HEADINGS = new Set(['added', 'changed', 'deprecated', 'removed'])

const bump = (last: Version, notes: string): Version => {
  const headings = [...notes.matchAll(/^###\s+(\w+)/gm)].map(match =>
    (match[1] ?? '').toLowerCase(),
  )
  return headings.some(heading => MINOR_HEADINGS.has(heading))
    ? [last[0], last[1] + 1, 0]
    : [last[0], last[1], last[2] + 1]
}

// --- CHANGELOG -------------------------------------------------------------

const isSectionHeading = (line: string) => line.startsWith('## [')
const isLinkReference = (line: string) => /^\[[^\]]+\]: /.test(line)

// The body of the "## [name]" section (without the heading), trimmed.
const sectionBody = (changelog: string, name: string): string | undefined => {
  const lines = changelog.split('\n')
  const start = lines.findIndex(line => line.startsWith(`## [${name}]`))
  if (start === -1) return undefined
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(
    line => isSectionHeading(line) || isLinkReference(line),
  )
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

// Moves the Unreleased notes under a new "## [version] - date" heading and
// points the link references at it. A CHANGELOG that already has a section
// for the version (written by hand) keeps its notes as they are.
const cutChangelog = (
  changelog: string,
  version: string,
  date: string,
): string => {
  if (sectionBody(changelog, version) !== undefined) return changelog

  const lines = changelog.split('\n')
  const unreleased = lines.findIndex(line => line.startsWith('## [Unreleased]'))
  const body = sectionBody(changelog, 'Unreleased') || FALLBACK_NOTES
  const section = ['## [Unreleased]', '', `## [${version}] - ${date}`, '', body]

  let out: Array<string>
  if (unreleased === -1) {
    const first = lines.findIndex(isSectionHeading)
    const at = first === -1 ? lines.length : first
    out = [...lines.slice(0, at), ...section, '', ...lines.slice(at)]
  } else {
    const rest = lines.slice(unreleased + 1)
    const end = rest.findIndex(
      line => isSectionHeading(line) || isLinkReference(line),
    )
    const after = end === -1 ? [] : rest.slice(end)
    out = [...lines.slice(0, unreleased), ...section, '', ...after]
  }

  // [Unreleased]: <repo>/compare/vOLD...HEAD
  const link = out.findIndex(line =>
    /^\[Unreleased\]: .+\/compare\/.+\.\.\.HEAD$/.test(line),
  )
  if (link !== -1) {
    const repo = (out[link] ?? '').replace(
      /^\[Unreleased\]: (.+)\/compare\/.*$/,
      '$1',
    )
    out.splice(
      link,
      1,
      `[Unreleased]: ${repo}/compare/v${version}...HEAD`,
      `[${version}]: ${repo}/releases/tag/v${version}`,
    )
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

const setPackageVersion = (packageJson: string, version: string): string =>
  packageJson.replace(/"version":\s*"[^"]*"/, `"version": "${version}"`)

// --- GitHub Release --------------------------------------------------------

const publishGitHubRelease = (tag: string, notes: string) => {
  if (DRY_RUN) {
    log(`DRY RUN: would publish the GitHub Release ${tag} with notes:`)
    log(notes)
    return
  }
  if (
    spawnSync('gh', ['release', 'view', tag], { stdio: 'ignore' }).status === 0
  ) {
    log(`The GitHub Release ${tag} already exists.`)
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'release-notes-'))
  const file = join(dir, 'notes.md')
  writeFileSync(file, `${notes}\n`)
  try {
    execFileSync(
      'gh',
      [
        'release',
        'create',
        tag,
        '--verify-tag',
        '--title',
        tag,
        '--notes-file',
        file,
      ],
      { stdio: 'inherit' },
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const summarize = (version: string) => {
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) {
    appendFileSync(summary, `### Released v${version}\n`)
  }
}

// --- main ------------------------------------------------------------------

git([
  'fetch',
  '--quiet',
  '--force',
  '--tags',
  REMOTE,
  `+refs/heads/${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}`,
])
const tip = git(['rev-parse', `refs/remotes/${REMOTE}/${BRANCH}`])

if (EXPECTED_SHA && tip !== EXPECTED_SHA) {
  log(
    `${BRANCH} moved on from ${EXPECTED_SHA.slice(0, 7)} to ${tip.slice(0, 7)}; the run for the newer commit releases both.`,
  )
  finish('superseded')
}

const tags = git(['tag', '--list', 'v*'])
  .split('\n')
  .map(tag => ({ tag, version: parseVersion(tag) }))
  .filter(
    (entry): entry is { tag: string; version: Version } =>
      entry.version !== undefined && /^v\d+\.\d+\.\d+$/.test(entry.tag),
  )
  .sort((a, b) => compareVersions(b.version, a.version))
const latest = tags[0]

if (latest) {
  const tagged = git(['rev-parse', `${latest.tag}^{commit}`])
  if (gitOk(['merge-base', '--is-ancestor', tip, tagged])) {
    log(`${BRANCH} is already released as ${latest.tag}.`)
    publishGitHubRelease(
      latest.tag,
      sectionBody(
        git(['show', `${latest.tag}:CHANGELOG.md`]),
        formatVersion(latest.version),
      ) || FALLBACK_NOTES,
    )
    finish('already-released')
  }
}

const packageJson = git(['show', `${tip}:package.json`])
const declared = parseVersion(
  (JSON.parse(packageJson) as { version?: string }).version ?? '',
)
if (!declared) {
  throw new Error('package.json has no X.Y.Z version.')
}
const changelog = git(['show', `${tip}:CHANGELOG.md`])

const last = latest?.version ?? declared
const next =
  compareVersions(declared, last) > 0
    ? declared
    : bump(last, sectionBody(changelog, 'Unreleased') ?? '')
const version = formatVersion(next)
const tag = `v${version}`
if (tags.some(entry => entry.tag === tag)) {
  throw new Error(`Tag ${tag} already exists but does not contain ${BRANCH}.`)
}

const nextChangelog = cutChangelog(changelog, version, TODAY)
const notes = sectionBody(nextChangelog, version) || FALLBACK_NOTES
log(
  `Releasing ${tag} (after ${latest?.tag ?? `package.json ${formatVersion(declared)}`}).`,
)

// Commit in a throwaway worktree so the current checkout is never disturbed.
const worktree = mkdtempSync(join(tmpdir(), 'release-'))
let superseded = false
try {
  git(['worktree', 'add', '--quiet', '--detach', worktree, tip])
  writeFileSync(
    join(worktree, 'package.json'),
    setPackageVersion(packageJson, version) + '\n',
  )
  writeFileSync(join(worktree, 'CHANGELOG.md'), nextChangelog + '\n')
  git(['add', 'package.json', 'CHANGELOG.md'], worktree)
  // A merge that set both by hand is tagged as it is.
  if (!gitOk(['-C', worktree, 'diff', '--cached', '--quiet'])) {
    git(['commit', '--quiet', '--no-verify', '-m', `Release ${tag}`], worktree)
  }

  if (DRY_RUN) {
    log(`DRY RUN: would push ${tag} and ${BRANCH} to ${REMOTE}.`)
  } else {
    git(['tag', '--annotate', tag, '--message', `Release ${tag}`], worktree)
    // Atomic: main and the tag land together or not at all. A push that
    // loses a race with a newer merge is rejected; that merge's own run
    // releases it.
    const push = spawnSync(
      'git',
      [
        'push',
        '--atomic',
        REMOTE,
        `HEAD:refs/heads/${BRANCH}`,
        `refs/tags/${tag}`,
      ],
      { cwd: worktree, stdio: 'inherit' },
    )
    if (push.status !== 0) {
      git(['tag', '--delete', tag])
      git(['fetch', '--quiet', REMOTE, BRANCH])
      if (git(['rev-parse', 'FETCH_HEAD']) === tip) {
        throw new Error(`Could not push ${tag}.`)
      }
      superseded = true
    }
  }
} finally {
  spawnSync('git', ['worktree', 'remove', '--force', worktree], {
    stdio: 'ignore',
  })
  rmSync(worktree, { recursive: true, force: true })
}

if (superseded) {
  log(`${BRANCH} moved on while releasing; the newer commit's run releases it.`)
  finish('superseded')
}

publishGitHubRelease(tag, notes)
summarize(version)
finish(`released ${tag}`)
