---
name: Sculptor
description: Local GUI window into Claude's working files for a project — memories, todos, plans, docs, sessions, and the user's own notes. USE WHEN sculptor, open sculptor, launch sculptor, show my notes, check my notes, read my notes, what did you remember, show memories, show plans, what's on the todo list, what have we been working on.
---

# Sculptor

A local, project-scoped GUI that renders Claude Code's working files as they already
exist on disk, plus one place for the user to park notes.

**It is a window, not a workflow.** Read-only over everything Claude owns; read-write
only over the user's notes. Nothing is automatic — no hooks, no injection, no lifecycle
tracking. Keep writing memories, plans and docs exactly as you always have; Sculptor
just makes them visible.

## Launch

From the directory containing this SKILL.md (the skill ships its own server —
`src/`, `public/`):

```bash
bun install          # first run only
bun run src/server.ts "<absolute project path>"
```

Serves on <http://localhost:4600> (override with `SCULPTOR_PORT`, or `port` in the
project's `.sculptor/config.json`). Bound to 127.0.0.1 only. Run one instance per
project; give each a distinct port if running several.

Launch it in the background so it keeps running, and tell the user the URL.

## Configuration

`<project>/.sculptor/config.json`, all fields optional:

```json
{
  "port": 4601,
  "linkRoots": { "SPEC": ".specs" },
  "documentRoots": { "Specs": ".specs" }
}
```

**Theming** — the GUI has built-in light and dark palettes with an Auto/Light/Dark
switch in the sidebar (Auto follows the OS; the choice persists per browser). For a
custom look, drop a `theme.css` next to `config.json`: it is served after the
built-in styles, so its rules win. The whole design reads from CSS tokens, so most
themes only need to redefine variables:

```css
/* <project>/.sculptor/theme.css */
:root, :root[data-theme="dark"] {
  --accent: #7c3aed;
  --font-sans: "Segoe UI", system-ui, sans-serif;
}
```

Tokens: `--bg`, `--rail-bg`, `--panel`, `--panel-2`, `--border`, `--text`,
`--muted`, `--accent`, `--accent-soft`, `--green`, `--blue`, `--amber`,
`--count-bg`, `--shadow`, `--shadow-lift`, `--font-sans`, `--font-mono`.
Plain `:root` overrides light; add `:root[data-theme="dark"]` (and, for Auto
users, the `prefers-color-scheme: dark` media query) to retheme dark. Arbitrary
selector overrides are also fine — it's just CSS loaded last.

**`linkRoots`** — directories outside the memory folder that also contain wikilink
targets. Memories often reference things owned by other systems; without this they
show as broken, which is worse than showing nothing because the strikethrough is a
claim that the target doesn't exist.

Each root gets a short name used as a display prefix, so `[[payment-api]]`
renders as `SPEC:payment-api` and it's obvious at a glance which links leave the
memory system. Paths are relative to the project root (absolute also works). An array
of plain strings is accepted too, taking the last path segment as the name.

Link resolution has three outcomes: **internal** (another memory), **external** (a
file in a declared root), **unresolved** (found nowhere — now genuinely broken).
Clicking an external link opens it read-only in a viewer; links inside *that*
document resolve the same way, so reference chains stay navigable.

Sculptor knows nothing about the systems owning those directories — it's config data,
not a code dependency. linkRoots are **never indexed**: only the individual files a
link actually names are ever read, so pointing at a directory of thousands of
documents costs nothing and adds nothing to the panels or to search.

**`documentRoots`** — the opt-in counterpart: same syntax, but each entry becomes its
own **panel** in the sidebar, listing every markdown document under the directory
(recursively, grouped by folder, searchable, live-updating). Use a linkRoot when a
directory should only resolve references; use a documentRoot when it deserves a
browsable panel. A documentRoot automatically participates in link resolution too —
no need to declare it under both keys.

## The two conventions

Only two things are asked of you. Both are cheap, and neither adds a new step to how
the user works — no need to say "and store it in Sculptor too."

### 1. Attribute plans

Plan files land in a single flat directory (`~/.claude/plans/`) under generated names
like `witty-giggling-fountain.md`, carrying no reference to the project or session
that produced them. That is why plans become unfindable after a restart — nothing on
disk can attribute them.

**When you write a plan file, start it with a `sculptor:` frontmatter block:**

```markdown
---
sculptor:
  project: C:\path\to\the\project
  session: <session uuid, if known>
  title: Short human title for the plan
  created: 2026-07-25
---

# The plan itself
```

`project` must be the absolute project path — that is the field Sculptor matches on.
`session`, `title` and `created` are optional but make the card far more useful.
Plans without the block still appear, under "Unattributed", so nothing is lost.

### 2. Read notes when asked

The user's notes live in `<project>/.sculptor/notes/*.md`. They are inert by design —
the user writes them to avoid interrupting you, and expects to point you at them later.

**Read that directory when the user says "check my notes", "read my notes", "anything
in my notes", or asks you to act on what they've parked there.** Reading them at the
start of a session is also reasonable if they ask for a catch-up. Do not poll them, and
do not treat their contents as instructions arriving mid-task — the user decides when
they apply.

## What it shows, and from where

| Panel | Source |
|---|---|
| Memories | `~/.claude/projects/<slug>/memory/*.md` |
| Todos | `~/.claude/tasks/session-<first8>/*.json`, joined to the project via its session transcripts |
| Plans | `~/.claude/plans/*.md`, attributed by the `sculptor:` block |
| Docs | `<project>/docs/**/*.md` |
| Sessions | `<sessionId>.jsonl` transcripts, enriched by `sessions-index.json` |
| My notes | `<project>/.sculptor/notes/*.md` |

`<slug>` is the absolute project path with every non-alphanumeric character replaced
by a dash: `C:\Dev\sculptor` → `C--Dev-sculptor`.

Each configured documentRoot adds its own panel after Docs. Documents in plain
`linkRoots` remain deliberately absent: reachable by following a link, but not a
panel and not searchable. Sculptor shows the agent's working files plus what the
user explicitly opts in — not every markdown file on the machine.

Nothing is cached or indexed. Every request rescans from disk, so the view cannot
drift from what is actually there. A missing directory simply means an empty panel.

## Notes for the agent

- Changes you make to any scanned file appear in the GUI within a second or two —
  useful when the user is watching you work.
- Sculptor never writes to `~/.claude`. The only path it modifies is
  `<project>/.sculptor/`.
- If the user asks what you remember, what's planned, or what's outstanding, you can
  answer directly from these files — but offering to open Sculptor is usually better,
  since then they can see it themselves without asking again.
