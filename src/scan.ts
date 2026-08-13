/**
 * Reads Claude Code's working files for one project and returns a single state object.
 *
 * Deliberately stateless: no index, no cache, no database. Every source lives at a
 * derivable path, so the scan rebuilds from disk on every request and therefore
 * cannot drift out of sync with reality. A missing directory is a normal condition
 * (no memory dir means no memories), never an error.
 */

import { existsSync, statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve as resolvePath } from "node:path";
import { parse as parseYaml } from "yaml";

import { allRoots } from "./config.ts";
import {
  docsDir,
  memoryDir,
  notesDir,
  plansDir,
  projectDir,
  projectSlug,
  samePath,
  sessionsIndexPath,
  taskDirForSession,
} from "./paths.ts";
import type {
  Config,
  Doc,
  LinkedDocument,
  LinkRoot,
  Memory,
  MemoryLink,
  Note,
  Plan,
  SessionSummary,
  State,
  Todo,
} from "./types.ts";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Split `---\nyaml\n---\nbody` into parsed frontmatter and the remaining body. */
export function splitFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (!match) return { data: {}, body: text };
  try {
    const data = parseYaml(match[1]!) ?? {};
    return {
      data: typeof data === "object" && !Array.isArray(data) ? data : {},
      body: text.slice(match[0].length),
    };
  } catch {
    // Malformed frontmatter shouldn't hide the document — show the raw text.
    return { data: {}, body: text };
  }
}

/** First markdown heading, else the first non-empty line, else the fallback. */
export function titleFrom(body: string, fallback: string): string {
  const heading = /^#{1,6}\s+(.+)$/m.exec(body);
  if (heading) return heading[1]!.trim();
  const line = body.split(/\r?\n/).find((l) => l.trim().length > 0);
  return line?.trim().slice(0, 120) || fallback;
}

/** Filenames in a directory, or an empty list if it doesn't exist / isn't readable. */
export async function listFiles(dir: string, ext = ".md"): Promise<string[]> {
  if (!existsSync(dir)) return [];
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(ext) && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export function mtime(path: string): string {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

/**
 * Memories: `~/.claude/projects/<slug>/memory/*.md`
 *
 * MEMORY.md is the agent-maintained pointer index. We skip it as a document and
 * read the individual files directly — they carry the same information plus
 * frontmatter, so the index can never disagree with what's rendered.
 */
/**
 * What a wikilink can resolve against: this project's memories, plus any
 * directories declared as `linkRoots`.
 */
export interface LinkContext {
  /** Normalised key -> memory filename. */
  memories: Map<string, string>;
  roots: LinkRoot[];
}

/**
 * A wikilink target may be written as a memory's filename or as its frontmatter
 * `name`, and the two rarely agree: files are snake_case while `name` is often
 * kebab-case or a whole Title Case sentence. Comparing on a separator-insensitive
 * key resolves both, otherwise most real links look broken.
 */
const linkKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A link name that could escape its root directory is never resolved. */
function isSafeLinkName(name: string): boolean {
  return name.length > 0 && !/[\\/]|\.\./.test(name);
}

export async function buildLinkContext(
  projectPath: string,
  roots: LinkRoot[],
): Promise<LinkContext> {
  const dir = memoryDir(projectPath);
  const memories = new Map<string, string>();

  for (const file of (await listFiles(dir)).filter((f) => f.toUpperCase() !== "MEMORY.MD")) {
    const { data } = splitFrontmatter(await readFile(join(dir, file), "utf8"));
    memories.set(linkKey(basename(file, ".md")), file);
    if (data.name) memories.set(linkKey(String(data.name)), file);
  }

  return { memories, roots };
}

/**
 * Resolve one wikilink.
 *
 * Link roots are probed with a direct existence check per link rather than by
 * listing their contents: those directories belong to other systems and can hold
 * thousands of files, none of which Sculptor has any business indexing. Only the
 * targets actually referenced are ever touched.
 *
 * Root matching is exact (`<name>.md`) rather than separator-insensitive. These
 * are other systems' canonical identifiers, and a fuzzy match risks silently
 * resolving to the wrong document.
 */
export function resolveLink(name: string, ctx: LinkContext): MemoryLink {
  if (ctx.memories.has(linkKey(name))) return { name, status: "internal" };

  if (isSafeLinkName(name)) {
    for (const root of ctx.roots) {
      const path = join(root.dir, `${name}.md`);
      if (existsSync(path)) return { name, status: "external", root: root.name, path };
    }
  }

  return { name, status: "unresolved" };
}

/** Distinct wikilinks in a body, in order of first appearance, each resolved. */
export function extractLinks(body: string, ctx: LinkContext): MemoryLink[] {
  const seen = new Set([...body.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1]!.trim()));
  return [...seen].map((name) => resolveLink(name, ctx));
}

/** `[text](sibling.md)` — no scheme, no path separators, no anchor. */
const SIBLING_MD_LINK = /\[[^\]]+\]\(([^)\s#?:\\/]+)\.md\)/g;

/**
 * Links inside a document that lives in a link root: its wikilinks, plus plain
 * markdown links to sibling documents.
 *
 * Not every system uses wikilinks — many cross-reference documents with
 * ordinary relative markdown links — and left as anchors those would navigate
 * the browser out of Sculptor entirely. Resolving them here lets the viewer
 * follow either syntax.
 */
export function extractDocLinks(body: string, root: LinkRoot, ctx: LinkContext): MemoryLink[] {
  const links = extractLinks(body, ctx);
  const seen = new Set(links.map((l) => l.name));

  for (const match of body.matchAll(SIBLING_MD_LINK)) {
    const name = match[1]!;
    if (seen.has(name) || !isSafeLinkName(name)) continue;
    seen.add(name);

    const path = join(root.dir, `${name}.md`);
    links.push(
      existsSync(path)
        ? { name, status: "external", root: root.name, path }
        : { name, status: "unresolved" },
    );
  }

  return links;
}

/**
 * Read a single document from a link root, for the viewer. Its own wikilinks are
 * resolved too, so following a chain of references keeps working.
 */
export async function readLinkedDocument(
  rootName: string,
  name: string,
  ctx: LinkContext,
): Promise<LinkedDocument | null> {
  const root = ctx.roots.find((r) => r.name === rootName);
  if (!root || !isSafeLinkName(name)) return null;

  const path = join(root.dir, `${name}.md`);
  if (!existsSync(path)) return null;

  const { data, body } = splitFrontmatter(await readFile(path, "utf8"));
  return {
    name,
    root: root.name,
    title: String(data.title ?? data.name ?? titleFrom(body, name)),
    path,
    body: body.trim(),
    links: extractDocLinks(body, root, ctx),
  };
}

async function scanMemories(projectPath: string, ctx: LinkContext): Promise<Memory[]> {
  const dir = memoryDir(projectPath);
  const files = (await listFiles(dir)).filter((f) => f.toUpperCase() !== "MEMORY.MD");

  const memories = await Promise.all(
    files.map(async (file): Promise<Memory> => {
      const path = join(dir, file);
      const { data, body } = splitFrontmatter(await readFile(path, "utf8"));
      return {
        file,
        path,
        name: String(data.name ?? basename(file, ".md")),
        description: String(data.description ?? ""),
        // Two frontmatter shapes exist in the wild: older memories put `type`
        // and `originSessionId` at the top level, newer ones nest them under
        // `metadata`. Read both rather than showing half of them as "unknown".
        type: String(data.metadata?.type ?? data.type ?? "unknown"),
        originSessionId: data.metadata?.originSessionId ?? data.originSessionId,
        links: extractLinks(body, ctx),
        body: body.trim(),
        modified: mtime(path),
      };
    }),
  );

  return memories.sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * Sessions: the `<sessionId>.jsonl` transcripts in `~/.claude/projects/<slug>`,
 * enriched with summaries from `sessions-index.json` where available.
 *
 * The transcript filenames are the authoritative list, not the index: the index
 * is written after the fact and does not exist at all in a fresh project, so
 * relying on it alone makes the *current* session invisible — and with it, the
 * current session's todos, which are the ones worth seeing.
 */
async function scanSessions(projectPath: string, warnings: string[]): Promise<SessionSummary[]> {
  const dir = projectDir(projectPath);
  const blank = (sessionId: string): SessionSummary => ({
    sessionId,
    summary: "",
    firstPrompt: "",
    messageCount: 0,
    gitBranch: "",
    created: "",
    modified: "",
  });

  // 1. Transcripts on disk — every session that has actually run here.
  const sessions = new Map<string, SessionSummary>();
  for (const file of await listFiles(dir, ".jsonl")) {
    const sessionId = basename(file, ".jsonl");
    sessions.set(sessionId, { ...blank(sessionId), modified: mtime(join(dir, file)) });
  }

  // 2. The index, when it exists, supplies summaries and timestamps.
  const indexPath = sessionsIndexPath(projectPath);
  if (existsSync(indexPath)) {
    try {
      const parsed = JSON.parse(await readFile(indexPath, "utf8"));
      const entries: any[] = Array.isArray(parsed?.entries) ? parsed.entries : [];
      for (const e of entries) {
        const sessionId = String(e.sessionId ?? "");
        if (!sessionId || e.isSidechain) continue;
        if (e.projectPath && !samePath(e.projectPath, projectPath)) continue;
        const existing = sessions.get(sessionId) ?? blank(sessionId);
        sessions.set(sessionId, {
          ...existing,
          summary: String(e.summary ?? "").trim(),
          firstPrompt: String(e.firstPrompt ?? "").trim().slice(0, 300),
          messageCount: Number(e.messageCount ?? 0),
          gitBranch: String(e.gitBranch ?? ""),
          created: String(e.created ?? ""),
          modified: String(e.modified ?? existing.modified),
        });
      }
    } catch (err) {
      warnings.push(`Could not parse sessions-index.json: ${(err as Error).message}`);
    }
  }

  return [...sessions.values()].sort((a, b) => b.modified.localeCompare(a.modified));
}

/**
 * Todos: `~/.claude/tasks/session-<first8>/<id>.json`
 *
 * The one join in the system. Tasks are stored per session with no project
 * reference, so the session list above is the lookup table: for each session
 * belonging to this project, read its task directory and union the results.
 */
async function scanTodos(sessions: SessionSummary[], warnings: string[]): Promise<Todo[]> {
  const summaryBySession = new Map(sessions.map((s) => [s.sessionId, s.summary]));
  const todos: Todo[] = [];

  await Promise.all(
    sessions.map(async (session) => {
      const dir = taskDirForSession(session.sessionId);
      if (!existsSync(dir)) return;

      for (const file of await listFiles(dir, ".json")) {
        const path = join(dir, file);
        try {
          const task = JSON.parse(await readFile(path, "utf8"));
          todos.push({
            id: String(task.id ?? basename(file, ".json")),
            subject: String(task.subject ?? "(untitled)"),
            description: String(task.description ?? ""),
            status: String(task.status ?? "pending"),
            blocks: Array.isArray(task.blocks) ? task.blocks.map(String) : [],
            blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy.map(String) : [],
            sessionId: session.sessionId,
            sessionSummary: summaryBySession.get(session.sessionId),
            modified: mtime(path),
          });
        } catch (err) {
          warnings.push(`Could not read task ${file}: ${(err as Error).message}`);
        }
      }
    }),
  );

  // Open work first, then most recently touched.
  const rank = (s: string) => (s === "in_progress" ? 0 : s === "pending" ? 1 : 2);
  return todos.sort(
    (a, b) => rank(a.status) - rank(b.status) || b.modified.localeCompare(a.modified),
  );
}

/**
 * Plans: `~/.claude/plans/*.md`
 *
 * A single flat directory shared by every project, with generated filenames like
 * `witty-giggling-fountain.md` that carry no project reference — which is why
 * plans become unfindable after a restart. Attribution comes from a `sculptor:`
 * frontmatter block the agent writes (see SKILL.md).
 *
 * Three outcomes: a plan claiming this project is ours, a plan claiming a
 * different project is someone else's and is dropped, and a plan claiming
 * nothing is returned as unattributed — visible rather than silently lost,
 * since being unfindable is the exact problem this is meant to solve.
 */
async function scanPlans(projectPath: string): Promise<{ mine: Plan[]; unattributed: Plan[] }> {
  const dir = plansDir();
  const mine: Plan[] = [];
  const unattributed: Plan[] = [];

  for (const file of await listFiles(dir)) {
    const path = join(dir, file);
    const { data, body } = splitFrontmatter(await readFile(path, "utf8"));
    const meta = data.sculptor ?? {};
    const plan: Plan = {
      file,
      path,
      title: String(meta.title ?? titleFrom(body, basename(file, ".md"))),
      project: meta.project ? String(meta.project) : undefined,
      sessionId: meta.session ? String(meta.session) : undefined,
      created: meta.created ? String(meta.created) : undefined,
      body: body.trim(),
      modified: mtime(path),
    };
    if (!plan.project) unattributed.push(plan);
    else if (samePath(plan.project, projectPath)) mine.push(plan);
    // else: belongs to another project — not ours to show.
  }

  const byDate = (a: Plan, b: Plan) => b.modified.localeCompare(a.modified);
  return { mine: mine.sort(byDate), unattributed: unattributed.sort(byDate) };
}

/** Docs: `<project>/docs/**` — every markdown file, recursively. */
export async function scanMarkdownDir(dir: string): Promise<Doc[]> {
  if (!existsSync(dir)) return [];

  const docs: Doc[] = [];
  for await (const rel of new Bun.Glob("**/*.md").scan({ cwd: dir, onlyFiles: true })) {
    const path = join(dir, rel);
    const { data, body } = splitFrontmatter(await readFile(path, "utf8"));
    docs.push({
      file: rel.replace(/\\/g, "/"),
      path,
      // Frontmatter title first — many docs open with a generic "## Overview"
      // heading that says nothing about the document.
      title: String(data.title ?? data.name ?? titleFrom(body, basename(rel, ".md"))),
      body: body.trim(),
      modified: mtime(path),
    });
  }
  // Grouped by folder in the UI — alphabetical keeps the grouping stable.
  return docs.sort((a, b) => a.file.localeCompare(b.file));
}

/** Docs: `<project>/docs/**` — every markdown file, recursively. */
const scanDocs = (projectPath: string) => scanMarkdownDir(docsDir(projectPath));

/** Notes: `<project>/.sculptor/notes/*.md` — the only files Sculptor writes. */
export async function scanNotes(projectPath: string): Promise<Note[]> {
  const dir = notesDir(projectPath);
  const notes = await Promise.all(
    (await listFiles(dir)).map(async (file): Promise<Note> => {
      const path = join(dir, file);
      const { data, body } = splitFrontmatter(await readFile(path, "utf8"));
      return {
        file,
        path,
        title: String(data.title ?? titleFrom(body, basename(file, ".md"))),
        body: body.trim(),
        created: String(data.created ?? mtime(path)),
        modified: mtime(path),
      };
    }),
  );
  return notes.sort((a, b) => b.created.localeCompare(a.created));
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function scan(projectPath: string, config: Config): Promise<State> {
  const warnings: string[] = [...config.warnings];

  const ctx = await buildLinkContext(projectPath, allRoots(config));
  const sessions = await scanSessions(projectPath, warnings);
  const [memories, todos, plans, docs, notes, docRootDocs] = await Promise.all([
    scanMemories(projectPath, ctx),
    scanTodos(sessions, warnings),
    scanPlans(projectPath),
    scanDocs(projectPath),
    scanNotes(projectPath),
    Promise.all(config.documentRoots.map((r) => scanMarkdownDir(r.dir))),
  ]);

  return {
    project: {
      path: projectPath,
      slug: projectSlug(projectPath),
      name: basename(projectPath) || projectPath,
      hasClaudeDir: existsSync(projectDir(projectPath)),
    },
    agentMode: "claude",
    scannedAt: new Date().toISOString(),
    linkRoots: config.linkRoots,
    docRoots: config.documentRoots.map((r, i) => ({ name: r.name, docs: docRootDocs[i]! })),
    memories,
    todos,
    plans: plans.mine,
    unattributedPlans: plans.unattributed,
    docs,
    sessions,
    notes,
    warnings,
  };
}

/** `bun run src/scan.ts <projectPath>` — prints the state as JSON. */
if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const target = resolvePath(process.argv[2] ?? process.cwd());
  console.log(JSON.stringify(await scan(target, loadConfig(target)), null, 2));
}
