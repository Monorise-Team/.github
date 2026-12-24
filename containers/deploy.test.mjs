import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";

const folder = mkdtempSync(join(tmpdir(), "deploy-test-"));
after(() => rmSync(folder, { recursive: true, force: true }));

// --- Wdrożenie na sztucznym AWS i Dockerze: każde polecenie trafia do dziennika

const FAKE = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const name = require("node:path").basename(process.argv[1]);
const args = process.argv.slice(2);
const cloud = JSON.parse(process.env.CLOUD);
appendFileSync(process.env.JOURNAL, [name, ...args].join(" ") + "\\n");
const say = (value) => console.log(typeof value === "string" ? value : JSON.stringify(value));
const stop = (text) => { console.error(text); process.exit(254); };
const service = args[args.indexOf("--service") + 1];
const answers = {
  "docker image ls": () => say(cloud.images.join("\\n")),
  "aws ecr get-login-password": () => say("haslo-do-rejestru"),
  "aws ssm get-parameter": () => cloud.parameterError
    ? stop(cloud.parameterError)
    : say({ cluster: "monorise-staging", subnets: ["subnet-1"], securityGroup: "sg-1" }),
  "aws ecs describe-services": () => say({ services: cloud.services.map((serviceName) => ({
    serviceName,
    desiredCount: cloud.desired,
    deployments: [
      { status: "ACTIVE", id: "stare" },
      { status: "PRIMARY", id: serviceName === cloud.rolledBack ? "przywrocone" : "nowe-" + serviceName },
    ],
  })) }),
  "aws ecs run-task": () => say(cloud.taskFailure
    ? { tasks: [], failures: [{ reason: cloud.taskFailure }] }
    : { tasks: [{ taskArn: "arn:aws:ecs:task/monorise-staging/abc123" }], failures: [] }),
  "aws ecs describe-tasks": () => say({ tasks: [{ containers: [{ exitCode: cloud.exitCode }], stoppedReason: "Koniec" }] }),
  "aws logs get-log-events": () => say(["log migracji"]),
  "aws ecs update-service": () => (cloud.updateError ? stop(cloud.updateError) : say("nowe-" + service)),
};
answers[[name, ...args.slice(0, 2)].join(" ")]?.();
`;
for (const name of ["aws", "docker"]) writeFileSync(join(folder, name), FAKE, { mode: 0o755 });

let runs = 0;
function deploy(app, services, cloud) {
  const journal = join(folder, `journal-${(runs += 1)}`);
  writeFileSync(journal, "");
  const defaults = { images: ["monorise-app-tools", "monorise-app-web"], services: [app], desired: 1, exitCode: 0 };
  const { status, stdout, stderr } = spawnSync(join(import.meta.dirname, "deploy.sh"), [app, services], {
    encoding: "utf8",
    env: {
      PATH: [folder, process.env.PATH].join(delimiter),
      CLOUD: JSON.stringify({ ...defaults, ...cloud }),
      JOURNAL: journal,
      AWS_ACCOUNT_ID: "000000000000",
      COMMIT: "0123456789abcdef",
    },
  });
  const calls = readFileSync(journal, "utf8").trim().split("\n");
  return { status, output: stdout + stderr, calls, index: (text) => calls.findIndex((call) => call.includes(text)) };
}

test("wysyła obrazy, robi migracje i dopiero potem odświeża serwer", () => {
  const { status, output, calls, index } = deploy("kivotasks", "", {});
  assert.equal(status, 0, output);
  const registry = "000000000000.dkr.ecr.eu-central-1.amazonaws.com/monorise";
  for (const image of ["kivotasks-web", "kivotasks-tools"]) {
    for (const tag of ["0123456789abcdef", "staging"]) assert.ok(index(`push --quiet ${registry}/${image}:${tag}`) > 0);
  }
  const lastPush = calls.findLastIndex((call) => call.startsWith("docker push"));
  assert.ok(lastPush < index("ecs run-task"));
  assert.ok(index("ecs run-task") < index("ecs wait tasks-stopped"));
  assert.ok(index("ecs wait tasks-stopped") < index("ecs update-service"));
  assert.match(calls[index("ecs run-task")], /--task-definition monorise-staging-kivotasks-tools /);
  assert.match(output, /log migracji[^]*Nowy kod działa: kivotasks/);
});

test("Core odświeża wszystkie swoje serwery, a panel bez bazy nie robi migracji", () => {
  const services = ["auth", "api", "operators"];
  const core = deploy("core", services.join(" "), { services });
  assert.equal(core.status, 0, core.output);
  for (const service of services) assert.ok(core.index(`--service ${service} --force-new-deployment`) > 0);

  const portal = deploy("portal", "", { images: ["monorise-app-web"] });
  assert.equal(portal.status, 0, portal.output);
  assert.equal(portal.index("ecs run-task"), -1);
  assert.ok(portal.index("--service portal --force-new-deployment") > 0);
});

test("nieudane migracje zostawiają stary kod", () => {
  for (const cloud of [{ exitCode: 1 }, { exitCode: undefined }, { taskFailure: "RESOURCE:MEMORY" }]) {
    const { status, output, index } = deploy("kivotasks", "", cloud);
    assert.equal(status, 1);
    assert.match(output, /::error::/);
    assert.equal(index("ecs update-service"), -1);
  }
});

test("bez serwerów testowych albo w nocy wysyła tylko obrazy", () => {
  const missing = "An error occurred (ParameterNotFound) when calling the GetParameter operation";
  for (const cloud of [{ parameterError: missing }, { desired: 0 }]) {
    const { status, output, index } = deploy("kivotasks", "", cloud);
    assert.equal(status, 0, output);
    assert.ok(index("kivotasks-web:staging") > 0);
    assert.equal(index("ecs run-task"), -1);
    assert.equal(index("ecs update-service"), -1);
  }
});

test("inny błąd AWS i wycofany nowy kod kończą się błędem", () => {
  const cases = [
    { parameterError: "An error occurred (AccessDeniedException)" },
    { updateError: "An error occurred (ServiceNotActiveException)" },
    { rolledBack: "kivotasks" },
  ];
  for (const cloud of cases) assert.notEqual(deploy("kivotasks", "", cloud).status, 0, JSON.stringify(cloud));
  assert.match(deploy("kivotasks", "", { rolledBack: "kivotasks" }).output, /AWS przywrócił poprzedni/);
});

// --- Gałąź preview na prawdziwych repozytoriach Git w katalogu tymczasowym

test("preview idzie tylko do przodu i tylko do commitów z dev", () => {
  const env = {
    PATH: process.env.PATH,
    ...Object.fromEntries(["AUTHOR", "COMMITTER"].map((who) => [`GIT_${who}_NAME`, "Test"])),
    ...Object.fromEntries(["AUTHOR", "COMMITTER"].map((who) => [`GIT_${who}_EMAIL`, "test@monorise.test"])),
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const origin = join(folder, "origin.git");
  const work = join(folder, "work");
  const git = (...args) => execFileSync("git", args, { cwd: work, env, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", origin], { env });
  execFileSync("git", ["init", "--quiet", "--initial-branch", "dev", work], { env });
  git("remote", "add", "origin", origin);
  const commit = (message) => {
    git("commit", "--quiet", "--allow-empty", "--message", message);
    return git("rev-parse", "HEAD");
  };
  const move = (...args) => {
    git("fetch", "--quiet", "origin");
    return spawnSync(join(import.meta.dirname, "move-preview.sh"), args, { cwd: work, env, encoding: "utf8" });
  };
  const preview = () => git("ls-remote", "origin", "refs/heads/preview").split("\t")[0];

  const first = commit("first");
  const second = commit("second");
  git("push", "--quiet", "origin", "dev");
  git("switch", "--quiet", "--create", "flow/feature/001-task");
  const task = commit("task");
  git("push", "--quiet", "origin", "flow/feature/001-task");

  assert.equal(move(first).status, 0);
  assert.equal(preview(), first);
  assert.equal(move().status, 0);
  assert.equal(preview(), second);
  assert.match(move("dev").stdout, /już na tym commicie/);
  for (const [requested, reason] of [
    [first, /do przodu/],
    [task, /tylko commity z dev/],
    ["flow/feature/001-task", /tylko commity z dev/],
    ["--all", /Nie znaleziono/],
  ]) {
    const { status, stderr } = move(requested);
    assert.equal(status, 1);
    assert.match(stderr, reason);
  }
  assert.equal(preview(), second);
});
