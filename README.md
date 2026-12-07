# Pied Piper

A desktop and web app for running several Claude Code agents at once, with a virtual office where
you can watch them work.

It's a fork of [T3 Code](https://github.com/pingdotgg/t3code), MIT licensed like the original.
The code was written with AI. It's experimental, so expect things to change or break.

![The virtual office, with agents at their desks](assets/piedpiper-office.jpg)

## Requirements

- [Bun](https://bun.sh) and [Node.js](https://nodejs.org) 24
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code), signed in with `claude auth login`
- [Codex](https://github.com/openai/codex) (optional), for Codex as a second provider

## Run it

```bash
bun install
bun run dev
```

The dev runner prints the URL it opens (`http://localhost:5733` by default).

For the desktop app, run:

```bash
bun run dev:desktop
```

## Build

```bash
bun run build
bun run dist:desktop:dmg
```

The build goes to `./release`. It's unsigned, so the first time you open it, right-click the app
and choose Open.

Linux AppImage builds (`bun run dist:desktop:linux`) also need ImageMagick.
