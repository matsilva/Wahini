#!/usr/bin/env bash
# Exercises scripts/sync-upstream.sh against throwaway local repositories:
# a bare "upstream" with tagged releases and an artist "fork" that has
# customized artist/theme.css. Runs in DRY_RUN mode, so nothing is pushed
# and gh is never called.
#
# Run: bun run test:sync

set -euo pipefail

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/sync-upstream.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.com
export GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.com
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=init.defaultBranch GIT_CONFIG_VALUE_0=main
unset GH_TOKEN AUDETIC_SYNC_TOKEN GITHUB_REPOSITORY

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
file_is() { [[ "$(git -C "$FORK" show "$1:$2")" == "$3" ]]; }

UP_WORK=$TMP/upstream-work UPSTREAM=$TMP/upstream.git FORK_REMOTE=$TMP/fork.git FORK=$TMP/fork

release() { # release <version> <changelog entry>
  local version=$1 entry=$2
  sed -i "s/\"version\": \"[^\"]*\"/\"version\": \"$version\"/" "$UP_WORK/package.json"
  {
    printf '# Changelog\n\n## [%s] - 2026-01-15\n\n### Added\n\n- %s\n' "$version" "$entry"
    tail -n +2 "$UP_WORK/CHANGELOG.md"
  } >"$UP_WORK/CHANGELOG.md.new"
  mv "$UP_WORK/CHANGELOG.md.new" "$UP_WORK/CHANGELOG.md"
  git -C "$UP_WORK" add -A
  git -C "$UP_WORK" commit -qm "Release v$version"
  git -C "$UP_WORK" tag "v$version"
  git -C "$UP_WORK" push -q origin main "v$version"
}

run_sync() { # run_sync [VAR=value...]; sets OUT and RESULT
  OUT=$(cd "$FORK" && env DRY_RUN=1 UPSTREAM_URL="$UPSTREAM" "$@" bash "$SCRIPT" 2>&1) || {
    printf '%s\n' "$OUT"
    fail "sync-upstream.sh exited non-zero"
    RESULT=error
    return
  }
  RESULT=$(grep '^RESULT: ' <<<"$OUT" | tail -n 1 | cut -d' ' -f2)
}

fork_commit() { # fork_commit <message>; commits and pushes the fork's main
  git -C "$FORK" add -A
  git -C "$FORK" commit -qm "$1"
  git -C "$FORK" push -q origin main
}

# --- upstream v0.1.0 ---------------------------------------------------------
git init -q --bare "$UPSTREAM"
git init -q "$UP_WORK"
git -C "$UP_WORK" remote add origin "$UPSTREAM"
mkdir -p "$UP_WORK/artist" "$UP_WORK/src" "$UP_WORK/.github/workflows"
printf '{\n  "name": "audetic-takes",\n  "version": "0.0.0"\n}\n' >"$UP_WORK/package.json"
printf '# Changelog\n' >"$UP_WORK/CHANGELOG.md"
printf ':root { --accent: orange; }\n' >"$UP_WORK/artist/theme.css"
printf 'app v1\n' >"$UP_WORK/src/app.txt"
printf 'name: CI\n' >"$UP_WORK/.github/workflows/ci.yml"
release 0.1.0 "First release."

# --- the artist forks at v0.1.0 and customizes artist/theme.css -------------
git clone -q --bare "$UPSTREAM" "$FORK_REMOTE"
git clone -q "$FORK_REMOTE" "$FORK"
git -C "$FORK" tag -l | xargs -r git -C "$FORK" tag -d >/dev/null
printf ':root { --accent: hotpink; }\n' >"$FORK/artist/theme.css"
fork_commit "My colors"

# --- upstream v0.2.0 also touches artist/ and adds a new artist file ---------
printf 'app v2\n' >"$UP_WORK/src/app.txt"
printf ':root { --accent: teal; }\n' >"$UP_WORK/artist/theme.css"
printf 'default logo\n' >"$UP_WORK/artist/logo.txt"
release 0.2.0 "Second release."

echo "Scenario: new release v0.2.0"
run_sync
check "result is pr" test "$RESULT" = pr
check "update branch has the v0.2.0 app change" file_is audetic-update/v0.2.0 src/app.txt 'app v2'
check "artist/theme.css keeps the fork's content" file_is audetic-update/v0.2.0 artist/theme.css ':root { --accent: hotpink; }'
check "new upstream artist file arrives" file_is audetic-update/v0.2.0 artist/logo.txt 'default logo'
check "update branch is at version 0.2.0" contains "$(git -C "$FORK" show audetic-update/v0.2.0:package.json)" '"version": "0.2.0"'
check "PR body has the 0.2.0 changelog section" contains "$OUT" '## [0.2.0]'
check "PR body has the 0.2.0 entry" contains "$OUT" 'Second release.'
check "PR body omits the already-installed 0.1.0" lacks "$OUT" '## [0.1.0]'
check "PR body tells the artist how to ship" contains "$OUT" 'Review and merge; the Deploy workflow ships it.'
check "PR title is right" contains "$OUT" "pull request 'Update Audetic Takes to v0.2.0'"
check "fork checkout stays on main" test "$(git -C "$FORK" branch --show-current)" = main
check "fork working tree untouched" test -z "$(git -C "$FORK" status --porcelain)"

echo "Scenario: already up to date"
git -C "$FORK" merge -q --ff-only audetic-update/v0.2.0
git -C "$FORK" push -q origin main
run_sync
check "result is up-to-date" test "$RESULT" = up-to-date
check "no PR or issue is proposed" lacks "$OUT" 'would open'

echo "Scenario: conflict outside artist/"
printf 'app v3 from upstream\n' >"$UP_WORK/src/app.txt"
release 0.3.0 "Third release."
before_conflict=$(git -C "$FORK" rev-parse main)
printf 'app v2 hacked by the artist\n' >"$FORK/src/app.txt"
fork_commit "Local hack"
run_sync
check "result is conflict" test "$RESULT" = conflict
check "an issue is opened instead of a PR" contains "$OUT" 'would open or update issue: Audetic Takes v0.3.0 needs a manual update'
# shellcheck disable=SC2016 # literal Markdown backticks
check "the issue names the conflicting file" contains "$OUT" '`src/app.txt`'
check "the issue points to Sync fork" contains "$OUT" 'Sync fork'
check "no PR is proposed" lacks "$OUT" 'would open or update pull request'
check "fork working tree untouched" test -z "$(git -C "$FORK" status --porcelain)"
git -C "$FORK" reset -q --hard "$before_conflict"
git -C "$FORK" push -q --force origin main

echo "Scenario: workflow change without AUDETIC_SYNC_TOKEN"
printf 'name: CI\non: push\n' >"$UP_WORK/.github/workflows/ci.yml"
release 0.4.0 "Fourth release."
git -C "$UP_WORK" tag v0.5.0-rc.1
git -C "$UP_WORK" push -q origin v0.5.0-rc.1
run_sync
check "pre-release v0.5.0-rc.1 is ignored" contains "$OUT" 'to 0.4.0'
check "result is needs-sync-fork" test "$RESULT" = needs-sync-fork
check "an issue explains Sync fork" contains "$OUT" 'click **Sync fork**'
check "the issue mentions AUDETIC_SYNC_TOKEN" contains "$OUT" 'AUDETIC_SYNC_TOKEN'
check "the issue lists 0.3.0 and 0.4.0 changes" contains "$OUT" '## [0.3.0]'
check "  ...including 0.4.0" contains "$OUT" '## [0.4.0]'
check "nothing is pushed" lacks "$OUT" 'would push'

echo "Scenario: workflow change with AUDETIC_SYNC_TOKEN"
run_sync AUDETIC_SYNC_TOKEN=dummy
check "result is pr" test "$RESULT" = pr
check "the branch is pushed" contains "$OUT" 'would push audetic-update/v0.4.0'
check "update branch has the workflow change" file_is audetic-update/v0.4.0 .github/workflows/ci.yml $'name: CI\non: push'
check "artist/theme.css still the fork's" file_is audetic-update/v0.4.0 artist/theme.css ':root { --accent: hotpink; }'

echo "Scenario: AUTO_UPDATE on a customized fork"
run_sync AUTO_UPDATE=true
check "a workflow change still needs Sync fork" test "$RESULT" = needs-sync-fork
run_sync AUTO_UPDATE=true AUDETIC_SYNC_TOKEN=dummy
check "result is updated" test "$RESULT" = updated
check "main gets the merge commit" contains "$OUT" 'would update main to v0.4.0 (merge)'
check "the PAT push starts Deploy by itself" contains "$OUT" 'Deploy starts from the push.'
check "no PR is proposed" lacks "$OUT" 'would open or update pull request'

echo "Scenario: AUTO_UPDATE on an untouched fork waits for the release"
printf 'app v5\n' >"$UP_WORK/src/app.txt"
git -C "$UP_WORK" commit -qam "A change, not released yet"
git -C "$UP_WORK" push -q origin main
FORK_REMOTE=$TMP/fork2.git FORK=$TMP/fork2
git clone -q --bare "$UPSTREAM" "$FORK_REMOTE"
git clone -q "$FORK_REMOTE" "$FORK"
git -C "$FORK" tag -l | xargs -r git -C "$FORK" tag -d >/dev/null
run_sync AUTO_UPDATE=true RELEASE_WAIT_SECONDS=1 RELEASE_POLL_SECONDS=1
check "result is pending" test "$RESULT" = pending
check "it waited for the release" contains "$OUT" 'Waiting for the upstream release'
run_sync AUTO_UPDATE=true
check "without waiting, it is up to date with v0.4.0" test "$RESULT" = up-to-date
release 0.5.0 "Fifth release."
run_sync AUTO_UPDATE=true RELEASE_WAIT_SECONDS=1 RELEASE_POLL_SECONDS=1
check "result is updated" test "$RESULT" = updated
check "main fast-forwards to v0.5.0" contains "$OUT" 'would update main to v0.5.0 (fast-forward)'
check "Deploy is started explicitly" contains "$OUT" 'would run the Deploy workflow on main'
check "fork working tree untouched" test -z "$(git -C "$FORK" status --porcelain)"

echo
if ((failures > 0)); then
  echo "$failures check(s) failed."
  exit 1
fi
echo "All checks passed."
