#!/usr/bin/env bash
# Exercises scripts/release.ts against throwaway local repositories: a bare
# "upstream" and a clone where the Release workflow would run. Pushes go to
# the bare repository; a fake gh records what would be published on GitHub.
#
# Run: bun run test:release

set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/release.ts"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=init.defaultBranch GIT_CONFIG_VALUE_0=main
export RELEASE_DATE=2026-01-15
unset GH_TOKEN EXPECTED_SHA DRY_RUN GITHUB_STEP_SUMMARY

failures=0
pass() { printf '  ok   %s\n' "$1"; }
fail() { printf '  FAIL %s\n' "$1"; failures=$((failures + 1)); }
check() { # check <description> <command...>
  local description=$1
  shift
  if "$@" >/dev/null 2>&1; then pass "$description"; else fail "$description"; fi
}
contains() { grep -qF -- "$2" <<<"$1"; }
lacks() { ! grep -qF -- "$2" <<<"$1"; }

UPSTREAM=$TMP/upstream.git WORK=$TMP/work CI=$TMP/ci GH_LOG=$TMP/gh.log

# A fake gh: "release view" succeeds once "release create" ran for the tag;
# "release create" logs its arguments and the notes file.
mkdir -p "$TMP/bin"
cat >"$TMP/bin/gh" <<EOF
#!/usr/bin/env bash
if [[ \$1 == release && \$2 == view ]]; then grep -qx "create \$3" "$GH_LOG" 2>/dev/null; exit; fi
if [[ \$1 == release && \$2 == create ]]; then
  echo "create \$3" >>"$GH_LOG"
  while [[ \$# -gt 0 ]]; do
    if [[ \$1 == --notes-file ]]; then sed 's/^/notes: /' "\$2" >>"$GH_LOG"; fi
    shift
  done
  exit 0
fi
echo "unexpected gh \$*" >&2; exit 1
EOF
chmod +x "$TMP/bin/gh"
export PATH="$TMP/bin:$PATH"

run_release() { # run_release [VAR=value...]; sets OUT and RESULT
  : >"$GH_LOG.run"
  OUT=$(cd "$CI" && env "$@" bun "$SCRIPT" 2>&1) || {
    printf '%s\n' "$OUT"
    fail "release.ts exited non-zero"
    RESULT=error
    return
  }
  RESULT=$(grep '^RESULT: ' <<<"$OUT" | tail -n 1 | cut -d' ' -f2-)
}

changelog() { # changelog <Unreleased body>
  printf '# Changelog\n\nIntro.\n\n## [Unreleased]\n\n%s\n\n## [0.1.0] - 2026-01-01\n\n### Added\n\n- First.\n\n[Unreleased]: https://example.com/repo/compare/v0.1.0...HEAD\n[0.1.0]: https://example.com/repo/releases/tag/v0.1.0\n' "$1" >"$WORK/CHANGELOG.md"
}

# The developer's checkout catches up with main (and its release commits).
sync_work() { git -C "$WORK" pull -q --rebase origin main; }

merge() { # merge <message>: a "merge to main" from the developer's checkout
  git -C "$WORK" add -A
  git -C "$WORK" commit -qm "$1"
  git -C "$WORK" push -q origin main
}

remote_file() { git -C "$UPSTREAM" show "main:$1"; }
remote_version() { sed -n 's/.*"version": "\([^"]*\)".*/\1/p' <<<"$(remote_file package.json)"; }

# --- 0.1.0 shipped before automation: no tags yet ----------------------------
git init -q --bare "$UPSTREAM"
git init -q "$WORK"
git -C "$WORK" remote add origin "$UPSTREAM"
printf '{\n  "name": "audetic-takes",\n  "version": "0.1.0",\n  "private": true\n}\n' >"$WORK/package.json"
changelog '### Added

- Count-in before recording.

### Fixed

- Seek bar on phones.'
git -C "$WORK" add -A
git -C "$WORK" commit -qm "Count-in"
git -C "$WORK" push -q origin main
git clone -q "$UPSTREAM" "$CI"

echo "Scenario: first automated release, no tags yet"
run_release
check "result is released v0.2.0" test "$RESULT" = 'released v0.2.0'
check "package.json on main is 0.2.0" test "$(remote_version)" = 0.2.0
check "package.json keeps its other fields" contains "$(remote_file package.json)" '"private": true'
check "the release commit is on main" test "$(git -C "$UPSTREAM" log -1 --format=%s main)" = 'Release v0.2.0'
check "it is committed by the Actions bot" test "$(git -C "$UPSTREAM" log -1 --format=%an main)" = 'github-actions[bot]'
check "tag v0.2.0 points at the release commit" test "$(git -C "$UPSTREAM" rev-parse 'v0.2.0^{commit}')" = "$(git -C "$UPSTREAM" rev-parse main)"
check "CHANGELOG has the 0.2.0 section" contains "$(remote_file CHANGELOG.md)" '## [0.2.0] - 2026-01-15'
check "Unreleased is now empty" contains "$(remote_file CHANGELOG.md)" $'## [Unreleased]\n\n## [0.2.0]'
check "Unreleased link compares from v0.2.0" contains "$(remote_file CHANGELOG.md)" '[Unreleased]: https://example.com/repo/compare/v0.2.0...HEAD'
check "0.2.0 link added" contains "$(remote_file CHANGELOG.md)" '[0.2.0]: https://example.com/repo/releases/tag/v0.2.0'
check "0.1.0 section kept" contains "$(remote_file CHANGELOG.md)" '## [0.1.0] - 2026-01-01'
check "GitHub Release v0.2.0 published" grep -qx 'create v0.2.0' "$GH_LOG"
check "its notes have the entries" grep -qx 'notes: - Count-in before recording.' "$GH_LOG"
check "its notes leave out 0.1.0" lacks "$(cat "$GH_LOG")" 'First.'
check "the checkout is untouched" test -z "$(git -C "$CI" status --porcelain)"
check "no worktree is left behind" test "$(git -C "$CI" worktree list | wc -l)" -eq 1

echo "Scenario: run again (no loop)"
run_release
check "result is already-released" test "$RESULT" = already-released
check "nothing new is pushed" test "$(git -C "$UPSTREAM" log -1 --format=%s main)" = 'Release v0.2.0'
check "the GitHub Release is not created twice" test "$(grep -cx 'create v0.2.0' "$GH_LOG")" -eq 1

echo "Scenario: a fix-only merge is a patch"
sync_work
changelog $'### Fixed\n\n- Upload retry.'
merge "Fix upload retry"
run_release
check "result is released v0.2.1" test "$RESULT" = 'released v0.2.1'
check "package.json on main is 0.2.1" test "$(remote_version)" = 0.2.1

echo "Scenario: a merge without CHANGELOG notes still releases"
sync_work
printf 'refactor\n' >"$WORK/code.txt"
merge "Refactor"
run_release
check "result is released v0.2.2" test "$RESULT" = 'released v0.2.2'
check "the notes fall back to a plain line" grep -qx 'notes: - Small fixes and improvements behind the scenes.' "$GH_LOG"

echo "Scenario: CI passed an older commit than main's tip"
sync_work
printf 'one\n' >"$WORK/code.txt"
merge "First quick merge"
older=$(git -C "$UPSTREAM" rev-parse main)
printf 'two\n' >"$WORK/code.txt"
merge "Second quick merge"
run_release EXPECTED_SHA="$older"
check "result is superseded" test "$RESULT" = superseded
check "nothing is pushed" test "$(git -C "$UPSTREAM" log -1 --format=%s main)" = 'Second quick merge'
run_release EXPECTED_SHA="$(git -C "$UPSTREAM" rev-parse main)"
check "the newer commit's run releases both" test "$RESULT" = 'released v0.2.3'

echo "Scenario: a feature merge is a minor"
sync_work
changelog $'### Added\n\n- Album art.'
merge "Album art"
run_release
check "result is released v0.3.0" test "$RESULT" = 'released v0.3.0'

echo "Scenario: a hand-picked version in package.json wins"
sync_work
sed -i 's/"version": "[^"]*"/"version": "1.0.0"/' "$WORK/package.json"
sed -i 's/^## \[Unreleased\]$/## [Unreleased]\n\n## [1.0.0] - 2026-01-10\n\n### Changed\n\n- Hand-written notes./' "$WORK/CHANGELOG.md"
merge "Prepare 1.0"
run_release
check "result is released v1.0.0" test "$RESULT" = 'released v1.0.0'
check "the hand-written section is kept as is" contains "$(remote_file CHANGELOG.md)" '## [1.0.0] - 2026-01-10'
check "  ...and not duplicated" test "$(grep -c '^## \[1.0.0\]' <<<"$(remote_file CHANGELOG.md)")" -eq 1
check "its notes are published" grep -qx 'notes: - Hand-written notes.' "$GH_LOG"

echo "Scenario: a missing GitHub Release is filled in on a re-run"
sed -i '/^create v1.0.0$/d' "$GH_LOG"
run_release
check "result is already-released" test "$RESULT" = already-released
check "the GitHub Release is created" grep -qx 'create v1.0.0' "$GH_LOG"

echo "Scenario: DRY_RUN"
sync_work
changelog $'### Fixed\n\n- Typo.'
merge "Typo"
before=$(git -C "$UPSTREAM" rev-parse main)
run_release DRY_RUN=1
check "it would release v1.0.1" test "$RESULT" = 'released v1.0.1'
check "nothing is pushed" test "$(git -C "$UPSTREAM" rev-parse main)" = "$before"
check "no tag is made" test -z "$(git -C "$CI" tag -l v1.0.1)"
check "nothing is published" lacks "$(cat "$GH_LOG")" 'create v1.0.1'

echo
if ((failures > 0)); then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
