# Monorise-Team/.github

Wspólne pliki organizacji Monorise:

| Gdzie | Co |
| --- | --- |
| `profile/` | profil organizacji na GitHubie (`profile/README.md`, grafiki, statystyki) |
| `CONTRIBUTING.md`, `SECURITY.md` | zasady pracy i zgłaszania podatności dla wszystkich repozytoriów |
| `templates/` | wzorce formularzy zgłoszeń i szablonu pull requestu |
| `.github/DISCUSSION_TEMPLATE/` | formularze kategorii [dyskusji organizacji](https://github.com/orgs/Monorise-Team/discussions) (Architektura (RFC), Pytania i odpowiedzi); zasady w CONTRIBUTING, punkt 7 |
| `templates/agents/` | wzorce wspólnych zasad dla agentów AI (`shared.md`, `GEMINI.md`, `copilot-instructions.md`, `sync-shared.yml`) |
| `labels/` | wspólne etykiety (`common.json`: `dependencies`, `good first issue`, `help wanted`) oraz obszary `area:`, ustawienia i dane „About” każdego repozytorium (`repos.json`) |
| `.github/workflows/` | automaty zgłoszeń i pull requestów, powrót `prod` do `dev`, synchronizacja wspólnych plików (`sync-shared.yml`) i audyt organizacji |
| `containers/` | wspólny przepis na obraz aplikacji Next.js, jego próba bez AWS i wdrożenie na serwery testowe (zob. „Kontenery aplikacji” i „Wdrożenia na serwery testowe”) |
| `scripts/repo-setup.mjs` | rozsyła formularze, pliki agentów, etykiety (usuwa zbędne poza `autorelease:*`), dane „About”, ustawienia (także uprawnienia GitHub Actions) i reguły ochrony gałęzi; uzupełnia metadane zgłoszeń i PR (`meta`), migruje stare etykiety (`migrate-labels`), uruchamia synchronizację i audyt |
| `renovate-config.json` | wspólne ustawienia Renovate: `"extends": ["github>Monorise-Team/.github:renovate-config"]` w `renovate.json` repozytorium |

```bash
node scripts/repo-setup.mjs sync AvenMail ../AvenMail                # formularze, szablon PR i pliki agentów
node scripts/repo-setup.mjs agents AvenMail ../AvenMail [--check]    # tylko pliki agentów AI
node scripts/repo-setup.mjs forms AvenMail ../AvenMail/.github       # tylko formularze i szablon PR
node scripts/repo-setup.mjs about AvenMail [--dry-run|--check]       # opis, strona i tematy na GitHubie
node scripts/repo-setup.mjs labels AvenMail [--dry-run]              # etykiety (tworzy, poprawia i usuwa zbędne)
node scripts/repo-setup.mjs migrate-labels AvenMail|--all [--dry-run] # jednorazowa migracja starych etykiet
node scripts/repo-setup.mjs protect AvenMail [--dry-run]             # ustawienia, uprawnienia Actions i reguły gałęzi
node scripts/repo-setup.mjs dispatch [AvenMail …]                    # natychmiastowa synchronizacja w repozytoriach
node scripts/repo-setup.mjs audit [--markdown raport.md]             # audyt repozytoriów organizacji
node scripts/repo-setup.mjs meta AvenMail [--issue 12] [--dry-run]   # uzupełnienie metadanych zgłoszeń i PR
```

## Kontenery aplikacji

Produkty, MonorisePortal i MonoriseAdmin działają na serwerach jako obrazy kontenerów (ADR-0125) z jednego przepisu. Repozytorium ma dwa pliki:

- `apps/web/container.json`: ustawienia serwera do próby, strona bez logowania, ścieżka kontroli stanu, a w produkcie także klient OAuth, baza i trasa API, która ją czyta (opis pól w `containers/smoke.mjs`),
- `.github/workflows/containers.yml`, który wywołuje `Monorise-Team/.github/.github/workflows/containers.yml@main` z uprawnieniami `contents: read` i `packages: read`.

Workflow buduje na ARM obraz `web` (serwer) i w produkcie `tools` (migracje, rejestracja uprawnień). Potem uruchamia je z pustą bazą założoną przez konto bez superużytkownika i przyjmującą tylko połączenia szyfrowane, atrapą Core i ustawieniami produkcyjnymi: sprawdza kontrolę stanu, strony, logowanie, odczyt danych z bazy i zamknięcie serwera. Niczego nie wysyła.

Certyfikaty baz AWS (RDS, Frankfurt) są w obrazach w `/etc/ssl/rds.pem`, a adres bazy na serwerze kończy się na `?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`. Migracje Prismy potrzebują jeszcze `&sslaccept=strict&sslcert=/etc/ssl/rds.pem`, bo bez tego nie sprawdzają certyfikatu.

Zmianę przepisu wypróbuj w jednym repozytorium przed scaleniem: wskaż tam na chwilę swoją gałąź w `uses: …@<gałąź>` i w `recipe-ref`. MonoriseCore ma własny `Dockerfile`, bo składa się z kilku serwerów.

## Wdrożenia na serwery testowe

Serwery testowe na AWS dostają kod tylko z gałęzi-wskaźnika `preview` (ADR-0097, ADR-0125). Każde repozytorium z serwerem ma `.github/workflows/deploy-preview.yml`, który wywołuje wspólny workflow o tej samej nazwie:

```yaml
name: Deploy Preview

on:
  pull_request:
    types: [opened, synchronize, reopened]
    branches: [prod]
  workflow_dispatch:
    inputs:
      ref:
        description: Gałąź albo commit z dev
        default: dev
  push:
    tags: ["preview-*"]

permissions:
  actions: write # start wdrożenia po przesunięciu gałęzi
  contents: write # przesunięcie gałęzi preview
  id-token: write # tymczasowy dostęp do AWS
  packages: read

jobs:
  preview:
    uses: Monorise-Team/.github/.github/workflows/deploy-preview.yml@main
    with:
      app: kivotasks
```

`app` to klucz z `modules/catalog` w MonoriseInfrastructure. MonoriseCore podaje też `targets` (cele z własnego `Dockerfile`) i `services` (swoje trzy serwery).

Co się dzieje po „Run workflow” (`gh workflow run deploy-preview.yml`), przy pull requeście wydania albo po oznaczeniu `preview-<opis>`:

1. `preview` przesuwa się do commita z `dev`, zawsze do przodu.
2. Na `preview` powstają obrazy i przechodzą tę samą próbę co w CI.
3. Obrazy trafiają do AWS, potem biegną migracje, a na końcu wchodzi nowy kod. Nieudane migracje zatrzymują wdrożenie i zostawiają stary kod. Kod, który nie wstaje, AWS wycofuje, a workflow kończy się błędem.

Bez zmiennej repozytorium `AWS_ACCOUNT_ID` workflow tylko przesuwa gałąź. Gdy serwery testowe są usunięte albo śpią (noc, weekend), wysyła same obrazy: po postawieniu serwerów nowy kod wejdzie sam, a po pobudce trzeba uruchomić wdrożenie jeszcze raz.

Skrypty (`containers/build.sh`, `move-preview.sh`, `deploy.sh`) mają testy na sztucznym AWS: `node --test containers/*.test.mjs`. MonoriseWebsite działa na Vercel i ma własny workflow.

Zasady opisuje [CONTRIBUTING.md](CONTRIBUTING.md).
