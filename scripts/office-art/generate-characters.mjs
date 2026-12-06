#!/usr/bin/env node
// Draws office characters as sprite sheets with the Codex CLI's image generation.
//
//   node scripts/office-art/generate-characters.mjs <work-dir> --stage <sheet|stand|turn>
//        [--style <picture>] [--concurrency 6] [--only <id>]
//
// <work-dir> holds one folder per character, named by its id (`agent-qa`,
// `character-…`). Each starts with the character's reference art:
//   agents: front.png, and back.png and sleeping.png if you have them
//   people: front.png
// The stages build on each other and each writes one picture per folder:
//   sheet  agents: sheet.png, 8 directions plus asleep. people: sheet.png, a walk cycle
//          in 5 directions (needs --style, a picture already in the office style)
//   stand  people only: stand.png, standing still in those 5 directions
//   turn   people only: turn.png, the walk and stand toward the left (3 directions)
// A stage skips a folder whose picture already passed, and retries a bad result twice.
// Afterwards run pack-characters.mjs.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { check, findPieces, option, raw } from "./sheets.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const prompt = (name) => fs.readFileSync(path.join(HERE, "prompts", `${name}.txt`), "utf8");

const STAGES = {
  sheet: {
    output: "sheet.png",
    applies: () => true,
    prompt: (kind) => prompt(kind === "agent" ? "robot" : "person-walk"),
    inputs: (kind, dir) =>
      kind === "agent"
        ? ["front.png", "back.png", "sleeping.png", "style.png"].filter((f) =>
            fs.existsSync(path.join(dir, f)),
          )
        : ["front.png", "style.png"],
    counts: (kind) => (kind === "agent" ? [5, 4] : [4, 4, 4, 4, 4]),
  },
  stand: {
    output: "stand.png",
    applies: (kind) => kind === "person",
    prompt: () => prompt("person-stand"),
    inputs: () => ["walk.png"],
    counts: () => [5],
  },
  turn: {
    output: "turn.png",
    applies: (kind) => kind === "person",
    prompt: () => prompt("person-turn"),
    inputs: () => ["walk.png", "stand.png"],
    counts: () => [5, 5, 5],
  },
};

const workDir = process.argv[2];
const stage = STAGES[option("stage")];
if (!workDir || !stage) {
  console.error(
    "usage: generate-characters.mjs <work-dir> --stage <sheet|stand|turn> [--style <picture>]",
  );
  process.exit(2);
}
const style = option("style");
const only = option("only");
const concurrency = Number(option("concurrency", "6"));

function codex(cwd, inputs, text) {
  return new Promise((done) => {
    const images = inputs.flatMap((file) => ["-i", file]);
    const child = spawn(
      "codex",
      ["exec", "-s", "workspace-write", "--skip-git-repo-check", ...images, "-"],
      {
        cwd,
        stdio: ["pipe", "ignore", "ignore"],
      },
    );
    const timer = setTimeout(() => child.kill("SIGKILL"), 8 * 60_000);
    child.on("close", () => {
      clearTimeout(timer);
      done();
    });
    child.stdin.end(text);
  });
}

async function run(id) {
  const dir = path.join(workDir, id);
  const kind = id.startsWith("agent-") ? "agent" : "person";
  if (!stage.applies(kind)) return;
  const status = path.join(dir, `${stage.output}.status`);
  if (fs.existsSync(status) && fs.readFileSync(status, "utf8").startsWith("ok")) return;
  // Each attempt runs in a scratch folder holding only its inputs, under the names the prompt uses.
  const scratch = path.join(dir, `.${path.parse(stage.output).name}`);
  fs.mkdirSync(scratch, { recursive: true });
  const inputs = stage.inputs(kind, dir);
  for (const file of inputs) {
    const from = file === "walk.png" ? "sheet.png" : file === "style.png" ? style : file;
    if (!from) throw new Error("the sheet stage for people needs --style <picture>");
    fs.copyFileSync(path.isAbsolute(from) ? from : path.join(dir, from), path.join(scratch, file));
  }
  let problem = "not run";
  for (let attempt = 1; attempt <= 3 && problem; attempt++) {
    fs.rmSync(path.join(scratch, stage.output), { force: true });
    await codex(scratch, inputs, stage.prompt(kind));
    const result = path.join(scratch, stage.output);
    problem = fs.existsSync(result)
      ? await raw(result).then((img) => check(img, findPieces(img), stage.counts(kind)))
      : `no ${stage.output}`;
  }
  if (!problem) fs.copyFileSync(path.join(scratch, stage.output), path.join(dir, stage.output));
  fs.writeFileSync(status, problem ? `failed: ${problem}\n` : "ok\n");
  console.log(`${problem ? "FAILED" : "ok"} ${id}${problem ? `: ${problem}` : ""}`);
}

const ids = fs
  .readdirSync(workDir)
  .filter(
    (entry) => fs.statSync(path.join(workDir, entry)).isDirectory() && (!only || entry === only),
  )
  .toSorted();
let next = 0;
await Promise.all(
  Array.from({ length: concurrency }, async () => {
    while (next < ids.length) await run(ids[next++]);
  }),
);
