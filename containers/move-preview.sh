#!/usr/bin/env bash
# Przesuwa gałąź-wskaźnik `preview` do commita z `dev`, zawsze do przodu i bez force push (ADR-0097):
#   move-preview.sh [gałąź albo commit]
set -euo pipefail

requested=${1:-dev}
fail() {
  echo "::error::$1" >&2
  exit 1
}

target=$(git rev-parse --verify --quiet --end-of-options "refs/remotes/origin/$requested^{commit}" ||
  git rev-parse --verify --quiet --end-of-options "$requested^{commit}") ||
  fail "Nie znaleziono gałęzi ani commita: $requested"
git merge-base --is-ancestor "$target" refs/remotes/origin/dev ||
  fail "Podgląd przyjmuje tylko commity z dev, a $target do niej nie należy"

current=$(git rev-parse --verify --quiet "refs/remotes/origin/preview^{commit}" || true)
if [ "$current" = "$target" ]; then
  message="Gałąź preview jest już na tym commicie"
else
  if [ -n "$current" ] && ! git merge-base --is-ancestor "$current" "$target"; then
    fail "Gałęzi preview ($current) nie da się przesunąć do przodu do $target. Ustaw ją raz ręcznie na commit z dev"
  fi
  git push --quiet origin "$target:refs/heads/preview"
  message="Przesunięto gałąź preview"
fi
echo "$message: $(git log -1 --format='%h %s' "$target")" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
