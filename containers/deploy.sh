#!/usr/bin/env bash
# Wdraża na serwery testowe obrazy `monorise-app-<cel>` zbudowane przez build.sh (ADR-0125):
#   AWS_ACCOUNT_ID=… COMMIT=<sha> deploy.sh kivotasks [usługi, gdy nazywają się inaczej niż aplikacja]
# Kolejność: obrazy, migracje z obrazu `tools`, nowy kod. Nieudane migracje zatrzymują wdrożenie, a stary kod działa
# dalej. Gdy serwerów testowych nie ma albo śpią (noc, weekend), trafiają tam tylko obrazy.
set -euo pipefail

app=$1
read -ra services <<<"${2:-$1}"
prefix=monorise-staging
registry=$AWS_ACCOUNT_ID.dkr.ecr.eu-central-1.amazonaws.com
export AWS_REGION=eu-central-1

summary() { echo "$1" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; }
fail() {
  echo "::error::$1" >&2
  exit 1
}

aws ecr get-login-password | docker login --username AWS --password-stdin "$registry"
images=$(docker image ls --filter "reference=monorise-app-*" --format '{{.Repository}}' | sort -u)
[ -n "$images" ] || fail "Brak zbudowanych obrazów"
for image in $images; do
  remote=$registry/monorise/$app-${image#monorise-app-}
  for tag in "$COMMIT" staging; do
    docker tag "$image" "$remote:$tag"
    docker push --quiet "$remote:$tag"
  done
done
summary "Obrazy wysłane: $app, commit ${COMMIT:0:7}"

errors=$(mktemp)
if ! settings=$(aws ssm get-parameter --name /monorise/staging/deployment --query Parameter.Value --output text 2>"$errors"); then
  grep --quiet ParameterNotFound "$errors" || fail "$(cat "$errors")"
  summary "Serwery testowe nie są teraz postawione. Nowy kod wejdzie, gdy je postawimy."
  exit
fi
cluster=$(jq --raw-output .cluster <<<"$settings")

running=$(aws ecs describe-services --cluster "$cluster" --services "${services[@]}" --output json |
  jq '[.services[].desiredCount] | add // 0')
if [ "$running" = 0 ]; then
  summary "Serwery testowe śpią. Gdy wstaną, uruchom wdrożenie jeszcze raz."
  exit
fi

run_tools() {
  local network result task state code
  network=$(jq --compact-output \
    '{awsvpcConfiguration: {subnets, securityGroups: [.securityGroup], assignPublicIp: "DISABLED"}}' <<<"$settings")
  result=$(aws ecs run-task --cluster "$cluster" --task-definition "$prefix-$app-tools" --launch-type FARGATE \
    --network-configuration "$network" --output json)
  task=$(jq --raw-output '.tasks[0].taskArn // empty' <<<"$result")
  [ -n "$task" ] || fail "AWS nie uruchomił migracji: $(jq --compact-output .failures <<<"$result")"

  aws ecs wait tasks-stopped --cluster "$cluster" --tasks "$task"
  state=$(aws ecs describe-tasks --cluster "$cluster" --tasks "$task" --output json)
  code=$(jq --raw-output '.tasks[0].containers[0].exitCode // "brak"' <<<"$state")
  aws logs get-log-events --log-group-name "/monorise/staging/$app-tools" --log-stream-name "ecs/main/${task##*/}" \
    --start-from-head --query 'events[].message' --output json | jq --raw-output '.[]' || true
  [ "$code" = 0 ] ||
    fail "Migracje nieudane (kod $code), nowy kod nie wszedł: $(jq --raw-output '.tasks[0].stoppedReason // ""' <<<"$state")"
  summary "Migracje i rejestracja gotowe"
}
if grep --quiet --line-regexp monorise-app-tools <<<"$images"; then run_tools; fi

deployments=()
for service in "${services[@]}"; do
  deployment=$(aws ecs update-service --cluster "$cluster" --service "$service" --force-new-deployment \
    --query "service.deployments[?status=='PRIMARY'].id | [0]" --output text)
  deployments+=("$deployment")
done
aws ecs wait services-stable --cluster "$cluster" --services "${services[@]}"

# AWS wycofuje kod, który nie wstaje, i wtedy usługa też jest stabilna. Dlatego sprawdzamy, czy działa to wdrożenie
state=$(aws ecs describe-services --cluster "$cluster" --services "${services[@]}" --output json)
for index in "${!services[@]}"; do
  current=$(jq --raw-output --arg name "${services[$index]}" \
    '.services[] | select(.serviceName == $name) | .deployments[] | select(.status == "PRIMARY") | .id' <<<"$state")
  [ "$current" = "${deployments[$index]}" ] ||
    fail "${services[$index]}: nowy kod nie wstał i AWS przywrócił poprzedni. Szczegóły są w logach usługi"
done
summary "Nowy kod działa: ${services[*]}"
