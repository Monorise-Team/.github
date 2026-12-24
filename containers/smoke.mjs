#!/usr/bin/env node
/**
 * Próba obrazu aplikacji Next.js bez AWS, uruchamiana w katalogu głównym aplikacji:
 *
 *   node ../.github/containers/smoke.mjs monorise-kivotasks
 *
 * Aplikację opisuje jej `apps/web/container.json`:
 *   env      ustawienia serwera; {random} to losowy sekret, {clientSecret} sekret klienta OAuth, {core} adres atrapy Core,
 *   page     strona bez logowania pod adresem aplikacji, na której sprawdzamy pliki statyczne,
 *   health   ścieżka kontroli stanu dla load balancera,
 *   product  tylko produkty: klucz (key), klient OAuth (clientId), baza (database) i trasa API czytająca bazę (read).
 *
 * Produkt dostaje pustą bazę założoną kontem o prawach takich jak konto główne RDS, która tak jak RDS przyjmuje tylko
 * połączenia szyfrowane, migracje i rejestrację uprawnień z obrazu `tools` oraz atrapę Core (fake-core.mjs). Wszystko działa w osobnej sieci Dockera i znika po próbie.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const images = process.argv[2];
if (!images) throw new Error("Podaj przedrostek obrazów, np. monorise-kivotasks");
const app = JSON.parse(readFileSync("apps/web/container.json", "utf8"));
const { product } = app;
const run = `smoke-${randomBytes(4).toString("hex")}`;
const names = { database: `${run}-database`, core: `${run}-core`, web: `${run}-web` };

const APP_HOST = "app.smoke.test";
const API_HOST = "api.smoke.test";
const CORE_URL = `http://${names.core}:4000`;
const clientSecret = randomBytes(32).toString("base64url");
const placeholders = { "{clientSecret}": () => clientSecret, "{core}": () => CORE_URL, "{random}": randomSecret };

function randomSecret() {
  return randomBytes(32).toString("base64");
}

const docker = (args, options = {}) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["pipe", "pipe", "inherit"], ...options }).trim();
const env = (values) => Object.entries(values).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
const step = (text) => console.log(`• ${text}`);
const fail = (text) => {
  throw new Error(text);
};

async function until(label, check, seconds = 60) {
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      last = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${label}: brak gotowości po ${seconds} s`, { cause: last });
}

function psql(user, sql) {
  const login = ["--username", user, "--dbname", "postgres", "--host", "127.0.0.1"];
  const args = ["exec", "--interactive", "--env", "PGPASSWORD=postgres", names.database, "psql", ...login];
  return docker([...args, "--quiet", "--set", "ON_ERROR_STOP=1"], { input: sql });
}

/** Certyfikat bazy tej próby; w kontenerach zastępuje certyfikaty RDS. */
const certificates = mkdtempSync(join(tmpdir(), `${run}-`));
const DATABASE_CA = "/etc/ssl/smoke.pem";
const trustDatabase = product ? ["--volume", `${join(certificates, "server.crt")}:${DATABASE_CA}:ro`] : [];

/** Włącza TLS i odrzuca połączenia nieszyfrowane, jak RDS (`rds.force_ssl`). */
function requireTls() {
  const [key, crt] = ["server.key", "server.crt"].map((file) => join(certificates, file));
  const subject = ["-subj", `/CN=${names.database}`, "-addext", `subjectAltName=DNS:${names.database}`];
  const request = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", ...subject];
  execFileSync("openssl", [...request, "-keyout", key, "-out", crt], { stdio: "ignore" });
  const data = "/var/lib/postgresql/data";
  const asPostgres = (command, input) =>
    docker(["exec", "--interactive", "--user", "postgres", names.database, "sh", "-c", command], { input });
  asPostgres(`umask 077 && cat > ${data}/server.key`, readFileSync(key));
  asPostgres(`umask 077 && cat > ${data}/server.crt`, readFileSync(crt));
  asPostgres(`sed -i 's/^host all all all/hostssl all all all/' ${data}/pg_hba.conf`);
  psql("postgres", "ALTER SYSTEM SET ssl = on;");
  psql("postgres", "SELECT pg_reload_conf();");
}

const database = (role, options = `?sslmode=verify-full&sslrootcert=${DATABASE_CA}`) => {
  const { database: name } = product;
  return `postgresql://${name}_${role}:${name}_${role}@${names.database}:5432/${name}${options}`;
};

/** Bez szyfrowania i z obcym certyfikatem baza ma być niedostępna. Łączy się paczka bazy, tak jak na serwerze. */
function expectRefusals() {
  const connect = `import { createDb } from "./packages/db/dist/index.js";
    const db = createDb(process.env.DATABASE_URL);
    await db.$queryRaw\`SELECT 1\`.then(() => console.log("polaczono"), () => console.log("odmowa"));
    await db.$disconnect();`;
  for (const options of ["", "?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem"]) {
    const answer = tools({ DATABASE_URL: database("app", options) }, [
      "node",
      "--input-type=module",
      "--eval",
      connect,
    ]);
    if (answer !== "odmowa") fail(`Baza przyjęła połączenie „${options}”: ${answer}`);
  }
}

/** Polecenia z obrazu `tools`: jednorazowe, w sieci próby. */
const tools = (values, command) =>
  docker(["run", "--rm", "--network", run, ...trustDatabase, ...env(values), `${images}-tools`, ...command]);

/** Żądanie tak, jak przekazuje je load balancer: adres kontenera, a nazwa strony tylko w nagłówkach. */
function call(host, path, headers = {}) {
  const { hostname, port } = new URL(call.base);
  const forwarded = { host, "x-forwarded-host": host, "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.7" };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path, headers: { ...forwarded, ...headers } }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

async function expectStatus(label, status, answer) {
  const { status: actual, text } = await answer;
  if (actual !== status) fail(`${label}: HTTP ${actual} zamiast ${status}\n${text.slice(0, 500)}`);
}

/** Migracje Prismy domyślnie tylko szyfrują połączenie; certyfikat sprawdzają dopiero z tymi ustawieniami. */
function migrate(ca) {
  const DATABASE_URL = `${database("owner")}&sslaccept=strict&sslcert=${ca}`;
  try {
    console.log(tools({ DATABASE_URL }, ["pnpm", "--filter", "{./packages/db}", "run", "migrate:deploy"]));
    return true;
  } catch (error) {
    console.log(error.stdout);
    return false;
  }
}

async function startProduct() {
  step("Baza założona przez konto bez superużytkownika, jak w RDS");
  docker([
    ...["run", "--detach", "--name", names.database, "--network", run],
    ...["--env", "POSTGRES_PASSWORD=postgres", "--tmpfs", "/var/lib/postgresql/data", "postgres:17-alpine"],
  ]);
  await until("baza", () => psql("postgres", "SELECT 1"));
  psql("postgres", "CREATE ROLE rds_master LOGIN PASSWORD 'postgres' NOSUPERUSER CREATEDB CREATEROLE;");
  psql("rds_master", readFileSync("docker/postgres-init.sql", "utf8"));

  requireTls();
  await until("baza z TLS", () => psql("postgres", "SHOW ssl;").includes("on"));

  step("Bez szyfrowania i z obcym certyfikatem baza jest niedostępna");
  expectRefusals();

  step("Migracje z obrazu tools");
  if (migrate("/etc/ssl/rds.pem")) fail("Migracje przyjęły bazę z obcym certyfikatem");
  if (!migrate(DATABASE_CA)) fail("Migracje nieudane");

  step("Atrapa Core i rejestracja uprawnień produktu");
  const settings = {
    url: CORE_URL,
    product: product.key,
    clientId: product.clientId,
    clientSecret,
    audience: `https://${API_HOST}`,
  };
  const script = `${join(import.meta.dirname, "fake-core.mjs")}:/repo/apps/web/smoke/fake-core.mjs:ro`;
  docker([
    ...["run", "--detach", "--name", names.core, "--network", run, "--volume", script],
    ...env({ SMOKE_CORE: JSON.stringify(settings) }),
    ...[`${images}-tools`, "node", "apps/web/smoke/fake-core.mjs"],
  ]);
  const line = await until("atrapa Core", () =>
    docker(["logs", names.core])
      .split("\n")
      .find((row) => row.startsWith("{")),
  );
  tools({ ...serverEnv(), NODE_ENV: "development" }, [
    "pnpm",
    "--filter",
    "{./apps/web}",
    "run",
    "permissions:register",
  ]);
  return JSON.parse(line).token;
}

let resolvedEnv;
/** Ustawienia serwera z `container.json`; sekrety losujemy raz na próbę. */
function serverEnv() {
  resolvedEnv ??= {
    CORE_AUTH_URL: CORE_URL,
    CORE_API_URL: CORE_URL,
    ...(product ? { DATABASE_URL: database("app") } : {}),
    ...Object.fromEntries(
      Object.entries(app.env).map(([name, value]) => [
        name,
        value.replace(/\{[a-zA-Z]+\}/g, (key) => (placeholders[key] ?? fail(`container.json: nieznane ${key}`))()),
      ]),
    ),
  };
  return resolvedEnv;
}

/** Certyfikaty RDS trafiły do obrazu i czyta je zwykły użytkownik. */
function expectRdsCertificates(image) {
  const read = `const { X509Certificate } = require("node:crypto");
    const all = require("node:fs").readFileSync("/etc/ssl/rds.pem", "utf8").match(/-----BEGIN[^]+?END CERTIFICATE-----/g);
    if (!all.every((pem) => new X509Certificate(pem).subject.includes("Amazon RDS eu-central-1"))) process.exit(1);`;
  docker(["run", "--rm", `${images}-${image}`, "node", "--eval", read]);
}

async function main() {
  step("Certyfikaty bazy AWS są w obrazach");
  for (const image of product ? ["tools", "web"] : ["web"]) expectRdsCertificates(image);

  docker(["network", "create", run]);
  const token = product ? await startProduct() : null;

  step("Bez ustawień kontrola stanu zatrzymuje wdrożenie");
  docker(["run", "--detach", "--name", names.web, "--network", run, "--publish", "127.0.0.1::3000", `${images}-web`]);
  call.base = `http://${docker(["port", names.web, "3000/tcp"]).split("\n")[0]}`;
  await until("serwer bez ustawień", () => call(APP_HOST, "/_next/brak"));
  const unready = await call("10.0.0.10", app.health);
  if (unready.status < 500) fail(`Kontrola stanu bez ustawień: HTTP ${unready.status}`);
  docker(["rm", "--force", names.web]);

  step("Start serwera z ustawieniami produkcyjnymi");
  docker([
    ...["run", "--detach", "--name", names.web, "--network", run, "--publish", "127.0.0.1::3000"],
    ...trustDatabase,
    ...env(serverEnv()),
    `${images}-web`,
  ]);
  call.base = `http://${docker(["port", names.web, "3000/tcp"]).split("\n")[0]}`;
  // Load balancer pyta adresem kontenera, a nie nazwą strony
  await until("kontrola stanu", async () => (await call("10.0.0.10", app.health)).status === 200);

  step("Strona aplikacji i jej pliki statyczne");
  const page = await call(APP_HOST, app.page);
  if (page.status !== 200) fail(`Strona ${app.page}: HTTP ${page.status}`);
  const assets = [...new Set(page.text.match(/\/_next\/static\/[^"'\\ ]+\.(?:css|js)/g) ?? [])];
  if (!assets.some((path) => path.endsWith(".css"))) fail("Strona nie wczytuje stylów");
  for (const path of assets.slice(0, 5)) await expectStatus(path, 200, call(APP_HOST, path));

  step("Logowanie prowadzi do Core i wraca na adres aplikacji");
  const signIn = await call(APP_HOST, "/api/auth/sign-in");
  const target = new URL(signIn.headers.location ?? fail(`Logowanie: HTTP ${signIn.status} bez przekierowania`));
  if (target.origin !== CORE_URL) fail(`Logowanie prowadzi do ${target.origin}`);
  const back = target.searchParams.get("redirect_uri");
  if (back !== `https://${APP_HOST}/api/auth/callback`) fail(`Powrót z logowania na ${back}`);

  if (product) {
    step("Strona produktu z adresem tego środowiska i odczyt danych z bazy");
    const site = await call(API_HOST, "/");
    if (site.status !== 200 || !site.text.includes(`href="https://${APP_HOST}`)) {
      fail(`Strona produktu (HTTP ${site.status}) nie prowadzi do https://${APP_HOST}`);
    }
    if (page.text.includes(`href="https://${APP_HOST}`)) fail("Pod adresem aplikacji odpowiada strona produktu");
    await expectStatus(`${product.read} bez tokenu`, 401, call(API_HOST, product.read));
    const bearer = { authorization: `Bearer ${token}` };
    await expectStatus(`${product.read} z tokenem`, 200, call(API_HOST, product.read, bearer));
  } else {
    step("Panel bez sesji przekierowuje na logowanie pod swoim adresem");
    const { status, headers } = await call(APP_HOST, "/");
    const { origin, pathname } = new URL(headers.location ?? fail(`Panel: HTTP ${status}`), `https://${APP_HOST}`);
    if (origin !== `https://${APP_HOST}` || pathname !== "/api/auth/sign-in")
      fail(`Panel prowadzi do ${origin}${pathname}`);
  }

  step("Logi, uprawnienia procesu i zamknięcie po SIGTERM");
  const logs = execFileSync("sh", ["-c", `docker logs ${names.web} 2>&1`], { encoding: "utf8" });
  const broken = logs.match(/.*(?:Cannot find (?:module|package)|permission denied|authentication failed|EACCES).*/i);
  if (broken) fail(`Błąd w logach serwera: ${broken[0]}`);
  console.log(logs.split("\n").slice(-40).join("\n"));
  if (docker(["exec", names.web, "id", "-u"]) === "0") fail("Serwer działa jako root");
  const before = Date.now();
  docker(["stop", "--time", "20", names.web]);
  const code = docker(["inspect", "--format", "{{.State.ExitCode}}", names.web]);
  if (code === "137") fail(`Serwer nie zamknął się sam przez ${Math.round((Date.now() - before) / 1000)} s`);
  console.log("Obraz działa.");
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  for (const name of [names.core, names.web]) {
    try {
      console.error(
        `--- ${name}\n${execFileSync("sh", ["-c", `docker logs --tail 40 ${name} 2>&1`], { encoding: "utf8" })}`,
      );
    } catch {
      // Ten kontener nie wystartował
    }
  }
} finally {
  for (const args of [
    ["rm", "--force", "--volumes", ...Object.values(names)],
    ["network", "rm", run],
  ]) {
    try {
      docker(args, { stdio: "ignore" });
    } catch {
      // Sprzątanie po częściowej próbie
    }
  }
  rmSync(certificates, { recursive: true, force: true });
}
