#!/usr/bin/env bash
# Buduje obrazy `monorise-app-<cel>` w katalogu głównym repozytorium aplikacji. Aplikacja z `apps/web/container.json`
# korzysta ze wspólnego przepisu, a repozytorium z własnym `Dockerfile` (MonoriseCore) podaje cele:
#   build.sh "auth api operator-auth tools"
set -euo pipefail

if [ -f apps/web/container.json ]; then
  recipe=$(dirname "$0")/web.Dockerfile
  targets=web
  if jq --exit-status .product apps/web/container.json >/dev/null; then targets="tools web"; fi
else
  recipe=Dockerfile
  targets=${1:?Podaj cele z Dockerfile}
fi

for target in $targets; do
  docker build --file "$recipe" --target "$target" \
    --secret id=github_packages_token,env=GITHUB_PACKAGES_TOKEN --tag "monorise-app-$target" .
done
docker image ls --filter "reference=monorise-app-*"
