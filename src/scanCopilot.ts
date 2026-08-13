/**
 * Reads GitHub Copilot CLI's working files for one project and returns a
 * Sculptor `State` — the exact same shape `scan.ts` produces for Claude Code,
 * so the existing GUI needs no changes to render Copilot mode.
 *
 * The mapping is necessarily different in kind, not just location: Copilot
 * has no per-project directory, no memory-file convention and no shared plans
 * directory. See SKILL.md and this project's session plan for the empirical
 * findings behind each choice below.
 */

import { existsSync } from "node:fs";
import { basename, join, resolve as resolvePath } from "node:path";
import { Database } from "bun:sqlite";

import { isSameOrSubPath, planPath, sessionDbPath, sessionStoreDbPath } from "./copilotPaths.ts";
import { docsDir } from "./paths.ts";
import {
  mtime,
  scanMarkdownDir,
  scanNotes,
  splitFrontmatter,
  titleFrom,
} from "./scan.ts";
import type { Config, Plan, SessionSummary, State, Todo } from "./types.ts";

/** Open a SQLite file readonly, or return null with a warning instead of throwing. */
function openReadonly(path: string, warnings: string[]): Database | null {
  if (!existsSync(path)) return null;
  try {
    return new Database(path, { readonly: true });
  } catch (err) {
    warnings.push(`Could not open ${path}: ${(err as Error).message}`);
    return null;
  }
}

/**
 * Every session recorded in `session-store.db` whose `cwd` or `repository`
 * is this project path or a subdirectory of it. This *is* Copilot's project
 * boundary — there is no directory to key off of, unlike Claude's slug.
 */
function findMatchingSessions(projectPath: string, warnings: string[]): SessionSummary[] {
  const db = openReadonly(sessionStoreDbPath(), warnings);
  if (!db) return [];

  try {
    const rows = db
      .query(
        "select id, cwd, repository, branch, summary, created_at, updated_at from sessions",
      )
      .all() as any[];

    const matches = rows.filter(
      (r) =>
        (r.cwd && isSameOrSubPath(projectPath, String(r.cwd))) ||
        (r.repository && isSameOrSubPath(projectPath, String(r.repository))),
    );

    return matches
      .map((r): SessionSummary => {
        const turns = db
          .query(
            "select user_message from turns where session_id = ? order by turn_index asc limit 1",
          )
          .get(r.id) as any;
        const count = (db.query("select count(*) as n from turns where session_id = ?").get(r.id) as any)?.n ?? 0;
        const checkpoints = (
          db.query("select count(*) as n from checkpoints where session_id = ?").get(r.id) as any
        )?.n ?? 0;

        return {
          sessionId: String(r.id),
          summary: String(r.summary ?? ""),
          firstPrompt: String(turns?.user_message ?? "").slice(0, 300),
          messageCount: Number(count) * 2, // user + assistant per turn
          gitBranch: String(r.branch ?? ""),
          created: String(r.created_at ?? ""),
          modified: String(r.updated_at ?? r.created_at ?? ""),
          checkpointCount: Number(checkpoints),
        };
      })
      .sort((a, b) => b.modified.localeCompare(a.modified));
  } catch (err) {
    warnings.push(`Could not read session-store.db: ${(err as Error).message}`);
    return [];
  } finally {
    db.close();
  }
}

/**
 * Todos live in each session's own `session.db` (`todos` + `todo_deps`
 * tables) — the same schema the `sql` tool exposes to the agent mid-session.
 * A session actively in use has this file open in WAL mode; readonly opens
 * from another process are safe (verified empirically this session) but a
 * failed open degrades to a warning rather than aborting the whole scan.
 */
function scanTodosForSession(session: SessionSummary, warnings: string[]): Todo[] {
  const db = openReadonly(sessionDbPath(session.sessionId), warnings);
  if (!db) return [];

  try {
    const tables = new Set(
      (db.query("select name from sqlite_master where type='table'").all() as any[]).map(
        (t) => t.name,
      ),
    );
    if (!tables.has("todos")) return [];

    const rows = db.query("select * from todos").all() as any[];
    const deps = tables.has("todo_deps")
      ? (db.query("select * from todo_deps").all() as any[])
      : [];

    const statusById = new Map(rows.map((r) => [String(r.id), String(r.status ?? "pending")]));
    const blockedByMap = new Map<string, string[]>();
    const blocksMap = new Map<string, string[]>();
    for (const d of deps) {
      const todoId = String(d.todo_id);
      const dependsOn = String(d.depends_on);
      if (statusById.get(dependsOn) !== "done") {
        blockedByMap.set(todoId, [...(blockedByMap.get(todoId) ?? []), dependsOn]);
      }
      blocksMap.set(dependsOn, [...(blocksMap.get(dependsOn) ?? []), todoId]);
    }

    return rows.map((r): Todo => {
      const id = String(r.id);
      return {
        id,
        subject: String(r.title ?? "(untitled)"),
        description: String(r.description ?? ""),
        status: String(r.status ?? "pending"),
        blocks: blocksMap.get(id) ?? [],
        blockedBy: blockedByMap.get(id) ?? [],
        sessionId: session.sessionId,
        sessionSummary: session.summary || undefined,
        modified: String(r.updated_at ?? r.created_at ?? session.modified),
      };
    });
  } catch (err) {
    warnings.push(`Could not read todos for session ${session.sessionId}: ${(err as Error).message}`);
    return [];
  } finally {
    db.close();
  }
}

/**
 * Plans: `plan.md` written directly into a session's own folder by `/plan`
 * mode. No shared directory and no attribution frontmatter to parse — the
 * session folder itself is the attribution, so only sessions already matched
 * to this project are considered.
 */
async function scanPlansForSessions(sessions: SessionSummary[]): Promise<Plan[]> {
  const plans: Plan[] = [];
  for (const session of sessions) {
    const path = planPath(session.sessionId);
    if (!existsSync(path)) continue;
    const text = await Bun.file(path).text();
    const { data, body } = splitFrontmatter(text);
    plans.push({
      file: "plan.md",
      path,
      title: String(data.sculptor?.title ?? data.title ?? titleFrom(body, "Plan")),
      sessionId: session.sessionId,
      created: mtime(path),
      body: body.trim(),
      modified: mtime(path),
    });
  }
  return plans.sort((a, b) => b.modified.localeCompare(a.modified));
}

export async function scanCopilot(projectPath: string, config: Config): Promise<State> {
  const warnings: string[] = [...config.warnings];

  const sessions = findMatchingSessions(projectPath, warnings);
  const todos = sessions.flatMap((s) => scanTodosForSession(s, warnings));
  const plans = await scanPlansForSessions(sessions);
  const docs = await scanMarkdownDir(docsDir(projectPath));
  const notes = await scanNotes(projectPath);

  // Copilot CLI has no persistent, agent-writable "remembered fact" store —
  // confirmed via docs and the `/memory` command, which only toggles
  // cross-session search rather than exposing a facts file. Per the working
  // decision for this project, Notes already covers that need; Memories stays
  // empty here rather than inventing a new convention.
  if (todos.length === 0 && sessions.length === 0) {
    warnings.push(
      "No Copilot sessions matched this project's path yet — nothing to show besides Docs and Notes.",
    );
  }

  return {
    project: {
      path: projectPath,
      slug: "",
      name: basename(projectPath) || projectPath,
      hasClaudeDir: sessions.length > 0,
    },
    agentMode: "copilot",
    scannedAt: new Date().toISOString(),
    linkRoots: config.linkRoots,
    docRoots: [],
    memories: [],
    todos,
    plans,
    unattributedPlans: [],
    docs,
    sessions,
    notes,
    warnings,
  };
}

/** `bun run src/scanCopilot.ts <projectPath>` — prints the state as JSON. */
if (import.meta.main) {
  const { loadConfig } = await import("./config.ts");
  const target = resolvePath(process.argv[2] ?? process.cwd());
  console.log(JSON.stringify(await scanCopilot(target, loadConfig(target)), null, 2));
}
