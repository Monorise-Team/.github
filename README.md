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
| `containers/` | wspólny przepis na obraz aplikacji Next.js i jego próba bez AWS (zob. „Kontenery aplikacji”) |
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

Certyfikaty baz AWS (RDS, Frankfurt) są w obrazach w `/etc/ssl/rds.pem`, a adres bazy na serwerze kończy się na `?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem`.

Zmianę przepisu wypróbuj w jednym repozytorium przed scaleniem: wskaż tam na chwilę swoją gałąź w `uses: …@<gałąź>` i w `recipe-ref`. MonoriseCore ma własny `Dockerfile`, bo składa się z kilku serwerów.

Zasady opisuje [CONTRIBUTING.md](CONTRIBUTING.md).
