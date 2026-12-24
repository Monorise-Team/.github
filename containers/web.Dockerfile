# Obraz aplikacji Next.js z katalogu apps/web: produkty, MonorisePortal i MonoriseAdmin (ADR-0125).
# Budowanie z katalogu głównego aplikacji, np. w KivoTasks:
#   docker build -f ../.github/containers/web.Dockerfile --target web \
#     --secret id=github_packages_token,env=GITHUB_PACKAGES_TOKEN -t monorise-kivotasks-web .
# Cele: web (serwer), tools (migracje i rejestracja uprawnień, uruchamiane jednorazowo).
# Klucz do prywatnych paczek @monorise-team/* jest tylko sekretem budowania i nie zostaje w żadnej warstwie.

# Certyfikaty, którymi Amazon podpisuje bazy RDS we Frankfurcie. Wskazuje je adres bazy (`sslrootcert`), więc
# ufamy im tylko przy połączeniu z bazą
FROM scratch AS database-certificates
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/eu-central-1/eu-central-1-bundle.pem /rds.pem

FROM node:24-alpine AS build
ENV CI=1 HUSKY=0 NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
RUN corepack enable
COPY . .
# Tylko aplikacja w przeglądarce i jej paczki, bez aplikacji na telefon i komputer
RUN --mount=type=secret,id=github_packages_token,env=GITHUB_PACKAGES_TOKEN \
    pnpm install --frozen-lockfile --filter "{./apps/web}..."
RUN pnpm --filter "{./apps/web}..." run build

FROM build AS tools
COPY --from=database-certificates /rds.pem /etc/ssl/rds.pem
CMD ["pnpm", "run"]

# Serwer bez menedżerów paczek: kod należy do roota, a proces działa jako zwykły użytkownik
FROM node:24-alpine AS web
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=database-certificates /rds.pem /etc/ssl/rds.pem
WORKDIR /app
COPY --from=build /repo/apps/web/.next/standalone ./
COPY --from=build /repo/apps/web/.next/static apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
