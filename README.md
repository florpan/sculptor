# Sculptor

![Sculptor — carving software out of the mountain](assets/sculptor-hero.png)

**A local GUI window into your AI agent's working files.**

Claude Code accumulates real, durable working state while you build together —
memories, todo lists, plans, session history, project docs. All of it lives in files
you never see, so in practice it may as well not exist: you end up asking the agent
what it remembers, what's on its list, and where that plan went.

Sculptor renders all of it in a small local web GUI, live, per project — plus one
place for **your** notes, so a passing thought has somewhere to go that isn't an
interruption or a notepad you'll forget.

It is built for **sculpting**: the working style where you stay inside the agent's
loop — discussing, testing, reviewing — rather than handing off a spec and getting
out of the way. The mode for learning, for critical code, and for keeping a codebase
you actually understand.

## What it shows

| Panel | Source | Access |
|---|---|---|
| **Memories** | `~/.claude/projects/<slug>/memory/*.md` | read-only |
| **Todos** | `~/.claude/tasks/`, joined to the project via its sessions | read-only |
| **Plans** | `~/.claude/plans/*.md`, attributed by frontmatter | read-only |
| **Docs** | `<project>/docs/**/*.md` | read-only |
| **Sessions** | transcript index — what ran here, and when | read-only |
| **My notes** | `<project>/.sculptor/notes/*.md` | **yours** |

A window, not a workflow: Sculptor never writes to `~/.claude`, keeps no database and
no index — every view is rescanned from disk, so it cannot drift from reality. The
only thing it writes is your notes. Nothing is automatic: notes stay inert until you
point your agent at them ("check my notes").

The UI updates live as the agent writes files, ships light and dark themes with an
Auto/Light/Dark switch, and supports full custom theming.

## Install

As an agent skill, via [`npx skills`](https://skills.sh):

```bash
npx skills add florpan/sculptor
```

Or clone and run directly:

```bash
git clone https://github.com/florpan/sculptor
cd sculptor
bun install
```

Requires [Bun](https://bun.sh). No build step, no framework, no external requests —
one server file, one HTML page, bound to `127.0.0.1` only.

## Run

```bash
bun run src/server.ts "C:\path\to\your\project"
```

Open <http://localhost:4600>. One instance per project; use `SCULPTOR_PORT` or the
config file to run several side by side.

## Configure

`<project>/.sculptor/config.json` — all fields optional:

```json
{
  "port": 4601,
  "linkRoots": { "SPEC": ".specs" },
  "documentRoots": { "Specs": ".specs" }
}
```

**`linkRoots`** teaches Sculptor where wikilink targets live *outside* the memory
folder. Memories often reference documents owned by other systems (feature specs,
ADRs); without this they'd render as broken links. Declared roots resolve them —
prefixed with the root's name (`SPEC:payment-api`), clickable, opening read-only
in a viewer that follows nested references too. linkRoots are **never indexed or
searched**: only the files a link actually names are ever read, so pointing at a
directory of thousands of documents costs nothing.

**`documentRoots`** is the opt-in counterpart: same syntax, but each entry becomes
its own **panel** in the sidebar — every markdown file under the directory, listed
recursively, grouped by folder, searchable, updating live. Use a linkRoot when a
directory should only resolve references; use a documentRoot when it deserves a
browsable panel. documentRoots participate in link resolution automatically, so
nothing needs declaring twice.

**Theming** — `<project>/.sculptor/theme.css` is loaded after the built-in styles.
The whole design reads from CSS tokens, so most themes are a few variable overrides:

```css
:root, :root[data-theme="dark"] {
  --accent: #7c3aed;
  --font-sans: "Iosevka Aile", system-ui, sans-serif;
}
```

## How agents plug in

`SKILL.md` (installed by `npx skills add`) tells the agent everything it needs. It
asks exactly two things, neither of which changes how you work:

1. **Attribute plans.** Claude Code writes plan files into one flat directory under
   generated names (`witty-giggling-fountain.md`) with no reference to project or
   session — which is why plans feel lost after a restart. The skill has the agent
   prepend a small `sculptor:` frontmatter block so plans file themselves under the
   right project. Unattributed plans still show up, in their own bucket.

2. **Read notes on request.** When you say "check my notes", the agent reads
   `.sculptor/notes/`. Never automatically.

## License

MIT
