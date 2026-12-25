import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { diffScanResults, type ScanResult } from "@ai-in-the-loop/xray-core";
import { parseDockerfile } from "../src/parser.js";
import { unpinnedInstalls } from "../src/rules.js";
import { discoverDockerfiles, scanDockerfile, scanDockerWorkspace } from "../src/scanner.js";

const DIGEST = `sha256:${"a".repeat(64)}`;

async function fixture(t: test.TestContext, files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "docker-xray-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split("/"));
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

function codes(result: ScanResult): string[] {
  return result.anomalies.map((anomaly) => anomaly.code).sort();
}

function find(result: ScanResult, code: string, target: string) {
  return result.anomalies.find((anomaly) => anomaly.code === code && anomaly.targetIds[1] === target);
}

test("accepts a pinned multi-stage Dockerfile without changing it", async (t) => {
  const root = await fixture(t, {
    "Dockerfile": [
      "# syntax=docker/dockerfile:1",
      "ARG NODE=node:22.11.0-alpine@" + DIGEST,
      "FROM ${NODE} AS build",
      "WORKDIR /app",
      "COPY package.json package-lock.json ./",
      "RUN --mount=type=cache,target=/root/.npm npm ci",
      "COPY [\"src\", \"./src\"]",
      "RUN apk add --no-cache git=2.45.2-r0 \\",
      "    # a comment inside a continued instruction",
      "    && pip install -r requirements.txt",
      "FROM scratch",
      "COPY --from=build /app/dist /dist",
      "COPY --from=0 /app/package.json /package.json",
      ""
    ].join("\n"),
    "package.json": "{}",
    "package-lock.json": "{}",
    "src/index.js": ""
  });
  const target = path.join(root, "Dockerfile");
  const before = await readFile(target);
  const result = await scanDockerfile(target);
  assert.deepEqual(codes(result), []);
  assert.equal(createHash("sha256").update(await readFile(target)).digest("hex"), createHash("sha256").update(before).digest("hex"));
  assert.equal(result.targetHash, createHash("sha256").update(before).digest("hex"));
  assert.deepEqual(result.units[0]?.shapes.map((shape) => [shape.id, shape.name, shape.metrics?.baseKind, shape.metrics?.pin]), [
    ["stage-0", "build", "image", "digest"],
    ["stage-1", "1", "scratch", "n/a"]
  ]);
});

test("reports unpinned images, build-argument images, and package installs", async (t) => {
  const root = await fixture(t, {
    "Dockerfile": [
      "ARG TAG",
      "ARG BASE=python",
      "FROM node",
      "FROM ubuntu:latest AS os",
      "FROM golang:1.23 AS go",
      "FROM ${BASE} AS py",
      "FROM registry.example.com:5000/team/app:${TAG}",
      "RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends curl ca-certificates=20240203",
      "RUN apk add --no-cache --virtual .build-deps gcc musl-dev=1.2.5-r0",
      "RUN pip install --no-cache-dir requests flask==3.0.3 && npm install -g typescript @angular/cli@18.2.0",
      "RUN npm install && pip install . && echo \"apt-get install vim\"",
      "COPY --from=nginx:latest /etc/nginx/nginx.conf /nginx.conf",
      ""
    ].join("\n")
  });
  const result = await scanDockerfile(path.join(root, "Dockerfile"));
  assert.equal(find(result, "DOCKERX-PIN-001", "image:node")?.severity, "warning");
  assert.deepEqual(find(result, "DOCKERX-PIN-001", "image:node")?.location, { line: 3, column: 6, endLine: 3, endColumn: 10 });
  assert.ok(find(result, "DOCKERX-PIN-001", "image:ubuntu:latest"));
  assert.equal(find(result, "DOCKERX-PIN-002", "image:golang:1.23")?.severity, "info");
  assert.equal(find(result, "DOCKERX-PIN-001", "image:python")?.targetIds[0], "stage-3");
  assert.deepEqual(find(result, "DOCKERX-PIN-003", "image:registry.example.com:5000/team/app:${TAG}")?.evidence.unresolved, ["TAG"]);
  assert.ok(find(result, "DOCKERX-PIN-001", "image:nginx:latest"));
  assert.deepEqual(find(result, "DOCKERX-PIN-004", "packages:apt:curl")?.evidence.packages, ["curl"]);
  assert.ok(find(result, "DOCKERX-PIN-004", "packages:apk:gcc"));
  assert.ok(find(result, "DOCKERX-PIN-004", "packages:pip:requests"));
  assert.ok(find(result, "DOCKERX-PIN-004", "packages:npm:typescript"));
  assert.equal(result.anomalies.filter((anomaly) => anomaly.code === "DOCKERX-PIN-004").length, 4);
  assert.equal(result.summary.errorCount, 0);
  assert.ok(result.anomalies.every((anomaly) => anomaly.review && anomaly.remediationHint));
});

test("recognizes pinned and unpinned install forms", () => {
  assert.deepEqual(unpinnedInstalls("python3 -m pip install --index-url simple uvicorn"), [{ manager: "pip", packages: ["uvicorn"] }]);
  assert.deepEqual(unpinnedInstalls("pip install ./pkg app.whl name@1 'django>=5' $EXTRA"), []);
  assert.deepEqual(unpinnedInstalls("npm i --global @scope/tool"), [{ manager: "npm", packages: ["@scope/tool"] }]);
  assert.deepEqual(unpinnedInstalls("apt-get install -y ./local.deb pkg=1.0 && apk add tool~=1.2"), []);
});

test("reports COPY and ADD sources that the build context cannot provide", async (t) => {
  const root = await fixture(t, {
    "Dockerfile": [
      "FROM alpine:3.20@" + DIGEST,
      "ENV NAME=app",
      "COPY missing.txt /a",
      "COPY src/App.js /b",
      "COPY assets/*.png /c/",
      "COPY ../secret.txt /d",
      "COPY secrets.env /e",
      "COPY logs /f",
      "COPY docs /g",
      "COPY src/*.js ./src/app.js /h/",
      "COPY $NAME.txt /i",
      "COPY <<EOF /j",
      "COPY not-a-real-file /inside-heredoc",
      "EOF",
      "ADD https://example.com/file.tar.gz /k",
      "ADD archive.tar /l",
      "COPY onlysource",
      "# dockerx-ignore DOCKERX-COPY-001",
      "COPY generated.txt /m",
      ""
    ].join("\n"),
    ".dockerignore": ["# comment", "*.env", "logs", "docs", "!docs/public", "**/*.tmp", ""].join("\n"),
    "src/app.js": "",
    "assets/readme.md": "",
    "secrets.env": "",
    "logs/a.log": "",
    "docs/public/index.md": ""
  });
  const result = await scanDockerfile(path.join(root, "Dockerfile"));
  assert.ok(find(result, "DOCKERX-COPY-001", "source:missing.txt"));
  assert.equal(find(result, "DOCKERX-COPY-001", "source:src/App.js")?.evidence.caseMismatch, "src/app.js");
  assert.ok(find(result, "DOCKERX-COPY-001", "source:assets/*.png"));
  assert.ok(find(result, "DOCKERX-COPY-002", "source:../secret.txt"));
  assert.equal(find(result, "DOCKERX-COPY-003", "source:secrets.env")?.evidence.ignoredBy, "*.env");
  assert.ok(find(result, "DOCKERX-COPY-003", "source:logs"));
  assert.ok(find(result, "DOCKERX-COPY-001", "source:archive.tar"));
  assert.ok(result.anomalies.some((anomaly) => anomaly.code === "DOCKERX-000" && /requires at least one source/.test(anomaly.message)));
  assert.deepEqual(codes(result), [
    "DOCKERX-000",
    "DOCKERX-COPY-001", "DOCKERX-COPY-001", "DOCKERX-COPY-001", "DOCKERX-COPY-001",
    "DOCKERX-COPY-002",
    "DOCKERX-COPY-003", "DOCKERX-COPY-003"
  ]);
  assert.match(String(result.units[0]?.metrics?.ignoreFile), /\.dockerignore$/);
});

test("uses the requested build context and the Dockerfile-specific ignore file", async (t) => {
  const root = await fixture(t, {
    "docker/api.Dockerfile": ["FROM alpine:3.20@" + DIGEST, "COPY services/api /app", "COPY shared /shared", ""].join("\n"),
    "docker/api.Dockerfile.dockerignore": "shared\n",
    ".dockerignore": "services\n",
    "services/api/main.go": "",
    "shared/lib.go": ""
  });
  const target = path.join(root, "docker", "api.Dockerfile");
  assert.deepEqual(codes(await scanDockerfile(target)), ["DOCKERX-COPY-001", "DOCKERX-COPY-001"]);
  const result = await scanDockerfile(target, { contextPath: root });
  assert.deepEqual(codes(result), ["DOCKERX-COPY-003"]);
  assert.ok(find(result, "DOCKERX-COPY-003", "source:shared"));
});

test("reports broken stage references", async (t) => {
  const root = await fixture(t, {
    "Dockerfile": [
      "FROM release AS base",
      "FROM alpine:3.20@" + DIGEST + " AS Builder",
      "COPY --from=bulider /out /out",
      "COPY --from=release /out /out",
      "COPY --from=5 /out /out",
      "COPY --from=builder /out /out",
      "RUN --mount=type=bind,from=missingstage,target=/src --mount=type=cache,target=/c true",
      "FROM alpine:3.20@" + DIGEST + " AS builder",
      "FROM builder AS release",
      "COPY --from=BUILDER /out /out",
      "COPY --from=0 /out /out",
      ""
    ].join("\n")
  });
  const result = await scanDockerfile(path.join(root, "Dockerfile"));
  assert.equal(find(result, "DOCKERX-STAGE-002", "ref:release")?.severity, "error");
  const typo = find(result, "DOCKERX-STAGE-001", "ref:bulider");
  assert.equal(typo?.severity, "warning");
  assert.equal(typo?.evidence.suggestion, "builder");
  assert.equal(find(result, "DOCKERX-STAGE-001", "ref:release")?.severity, "error");
  assert.equal(find(result, "DOCKERX-STAGE-001", "ref:5")?.severity, "error");
  assert.match(find(result, "DOCKERX-STAGE-001", "ref:builder")?.message ?? "", /being built/);
  assert.ok(find(result, "DOCKERX-STAGE-001", "ref:missingstage"));
  assert.equal(find(result, "DOCKERX-STAGE-003", "alias:builder")?.location?.line, 8);
  assert.deepEqual(codes(result), [
    "DOCKERX-STAGE-001", "DOCKERX-STAGE-001", "DOCKERX-STAGE-001", "DOCKERX-STAGE-001", "DOCKERX-STAGE-001",
    "DOCKERX-STAGE-002",
    "DOCKERX-STAGE-003"
  ]);
});

test("parses escape directives, continuations, and heredocs", () => {
  const parsed = parseDockerfile([
    "# escape=`",
    "FROM mcr.microsoft.com/windows/nanoserver:ltsc2022 `",
    "  AS base",
    "RUN <<EOF",
    "apt-get install -y curl",
    "FROM not-an-instruction",
    "EOF",
    "RUN echo a <<< \"$X\"",
    "RUN cat <<-'END' > /f",
    "\tbody",
    "\tEND",
    "COPY <<UNCLOSED /x",
    "tail"
  ].join("\r\n"));
  assert.deepEqual(parsed.instructions.map((instruction) => [instruction.keyword, instruction.startLine, instruction.endLine]), [
    ["FROM", 2, 3],
    ["RUN", 4, 7],
    ["RUN", 8, 8],
    ["RUN", 9, 11],
    ["COPY", 12, 13]
  ]);
  assert.equal(parsed.instructions[0]?.args, "mcr.microsoft.com/windows/nanoserver:ltsc2022 AS base");
  assert.deepEqual(parsed.issues, [{ line: 12, message: "Heredoc 'UNCLOSED' is not terminated." }]);
});

test("keeps quoted redirections, exceptions, and unsupported patterns from producing false findings", async (t) => {
  const quoted = parseDockerfile(["FROM scratch", "RUN echo \"a <<EOF\" 'b <<EOF'", "RUN cat <<\"EOF\"", "body", "EOF", "RUN echo end \\\\", "COPY a /a"].join("\n"));
  assert.deepEqual(quoted.instructions.map((instruction) => [instruction.keyword, instruction.startLine, instruction.endLine]), [
    ["FROM", 1, 1], ["RUN", 2, 2], ["RUN", 3, 5], ["RUN", 6, 6], ["COPY", 7, 7]
  ]);
  assert.deepEqual(quoted.issues, []);
  assert.deepEqual(unpinnedInstalls("npm install -g npm@latest pnpm@9.12.0"), [{ manager: "npm", packages: ["npm@latest"] }]);

  const root = await fixture(t, {
    "Dockerfile": ["FROM scratch", "COPY src/app /app", "COPY src/other /other", "COPY --parents src/**/app /x", "COPY [z-a].txt /y", ""].join("\n"),
    ".dockerignore": ["src", "!src/app", "[z-a]", ""].join("\n"),
    "src/app/main.txt": "",
    "src/other/main.txt": "",
    "all/Dockerfile": "FROM scratch\nCOPY * /app/\n",
    "all/.dockerignore": "*\n",
    "all/data.txt": ""
  });
  const result = await scanDockerfile(path.join(root, "Dockerfile"));
  assert.deepEqual(result.anomalies.map((anomaly) => [anomaly.code, anomaly.targetIds[1]]), [
    ["DOCKERX-COPY-003", "source:src/other"],
    ["DOCKERX-COPY-001", "source:[z-a].txt"]
  ]);
  assert.deepEqual(codes(await scanDockerfile(path.join(root, "all", "Dockerfile"))), ["DOCKERX-COPY-003"]);
});

test("reports structural errors", async (t) => {
  const root = await fixture(t, {
    "empty.Dockerfile": "# nothing\nRUN true\n",
    "early.Dockerfile": "ARG V=1\nRUN true\nFROM alpine:${V}\n"
  });
  const empty = await scanDockerfile(path.join(root, "empty.Dockerfile"));
  assert.deepEqual(codes(empty), ["DOCKERX-000"]);
  assert.match(empty.anomalies[0]?.message ?? "", /no FROM/);
  const early = await scanDockerfile(path.join(root, "early.Dockerfile"));
  assert.deepEqual(codes(early), ["DOCKERX-000", "DOCKERX-PIN-002"]);
  assert.equal(early.units[0]?.shapes[0]?.metrics?.resolvedBase, "alpine:1");
});

test("rejects targets outside the allowed roots", async (t) => {
  const root = await fixture(t, {
    "workspace/Dockerfile": "FROM scratch\n",
    "outside/Dockerfile": "FROM scratch\n"
  });
  const workspace = path.join(root, "workspace");
  await assert.rejects(scanDockerfile(path.join(root, "outside", "Dockerfile"), { allowedRoots: [workspace] }), /DOCKERX_BOUNDARY: Dockerfile/);
  await assert.rejects(scanDockerfile(path.join(workspace, "Dockerfile"), { allowedRoots: [workspace], contextPath: root }), /DOCKERX_BOUNDARY: Build context/);
  await assert.rejects(scanDockerfile(path.join(workspace, "Dockerfile"), { maxBytes: 4 }), /exceeds the 4-byte limit/);
  await assert.rejects(scanDockerfile(workspace), /not a directory/);
  assert.equal((await scanDockerfile(path.join(workspace, "Dockerfile"), { allowedRoots: [path.join(root, "missing"), workspace] })).summary.targetCount, 1);
});

test("discovers Dockerfiles in a workspace and reports the file limit", async (t) => {
  const root = await fixture(t, {
    "Dockerfile": "FROM scratch\n",
    "Dockerfile.dockerignore": "x\n",
    "api/Containerfile": "FROM node\n",
    "api/web.dockerfile": "FROM scratch\nCOPY nothing /x\n",
    "api/Dockerfile.dev": "FROM scratch\n",
    "node_modules/pkg/Dockerfile": "FROM node\n",
    "notes/dockerfile-guide.md": ""
  });
  const discovered = await discoverDockerfiles(root);
  assert.deepEqual(discovered.files.map((file) => path.relative(root, file).replaceAll(path.sep, "/")), ["Dockerfile", "api/Containerfile", "api/Dockerfile.dev", "api/web.dockerfile"]);
  const scan = await scanDockerWorkspace(root);
  assert.equal(scan.scannedCount, 4);
  assert.equal(scan.limited, false);
  assert.deepEqual(scan.results.flatMap(codes), ["DOCKERX-PIN-001", "DOCKERX-COPY-001"]);
  const limited = await scanDockerWorkspace(root, { maxFiles: 2 });
  assert.equal(limited.scannedCount, 2);
  assert.equal(limited.limited, true);
});

test("diff classifies a fixed and a new finding", async (t) => {
  const root = await fixture(t, { "Dockerfile": "FROM node\nCOPY a.txt /a\n" });
  const target = path.join(root, "Dockerfile");
  const before = await scanDockerfile(target);
  await writeFile(target, "FROM node\n\nCOPY --from=ghost /a /a\n", "utf8");
  const diff = diffScanResults(before, await scanDockerfile(target));
  assert.deepEqual(diff.resolved.map((anomaly) => anomaly.code), ["DOCKERX-COPY-001"]);
  assert.deepEqual(diff.persisted.map((anomaly) => anomaly.code), ["DOCKERX-PIN-001"]);
  assert.deepEqual(diff.regressed.map((anomaly) => anomaly.code), ["DOCKERX-STAGE-001"]);
});
