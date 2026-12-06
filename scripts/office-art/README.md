# Office art

The scripts that make the virtual office's pictures. The generated source art is not kept in the
repository (it runs to hundreds of megabytes); only the compact results in `apps/web/public` are.

## The building and furniture

`bake-building.mjs` turns the painted building, the bay panorama and the furniture sprite sheets
into `apps/web/public/office/*.webp`. It cuts the window glass out of each building painting so the
panorama shows through, joins the panorama sections, and prints every furniture piece's rectangle
for `apps/web/src/components/office-mode/officeKit.ts`.

```bash
bun run --cwd scripts office-art:bake-building <source-art dir> ../apps/web/public/office
```

The script's header lists the files the source folder needs.

## The characters

Characters are drawn by the Codex CLI's image generation, from the prompts in `prompts/`, and then
packed into the sprite sheets the office renderer reads.

1. Make a work folder with one folder per character, named by its id (`agent-qa`,
   `character-…`), holding its reference art: `front.png` (agents can add `back.png` and
   `sleeping.png`).
2. Draw the sheets, stage by stage. `--style` is a picture already in the office's style; any
   packed agent sheet does.

   ```bash
   bun run --cwd scripts office-art:generate <work dir> --stage sheet --style ../apps/web/public/characters/sheets/agent-qa.webp
   bun run --cwd scripts office-art:generate <work dir> --stage stand
   bun run --cwd scripts office-art:generate <work dir> --stage turn
   ```

   Each stage writes one picture per folder (`sheet.png`, `stand.png`, `turn.png`), checks that it
   has the right number of figures on a transparent background, and retries a bad one twice. A
   stage skips folders that already passed, so it can be run again after a failure.

3. Pack them:

   ```bash
   bun run --cwd scripts office-art:pack <work dir> ../apps/web/public/characters
   ```

The sheet layouts are described in the repository's `AGENTS.md`. Generating needs the `codex` CLI
signed in, and costs one image generation per character per stage.
