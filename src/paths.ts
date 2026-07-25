/**
 * Path derivation for Claude Code's on-disk working files.
 *
 * Every location Sculptor reads is derivable from the project path plus the
 * Claude home directory — there is no index to maintain and nothing to keep in
 * sync. The one non-obvious join is todos: they are stored per *session*, so
 * mapping them to a project requires sessions-index.json as a lookup table.
 */

import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** `~/.claude`, or CLAUDE_CONFIG_DIR when the user has relocated it. */
export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude");
}

/**
 * Claude Code's project directory name: the absolute path with every
 * non-alphanumeric character replaced by a dash, case preserved.
 *
 *   C:\Dev\sculptor      -> C--Dev-sculptor
 *   C:\dev\lab-gateway   -> C--dev-lab-gateway
 *
 * Non-ASCII characters collapse to dashes too, which is why a path containing
 * "gränngården" appears on disk as "granng-rden".
 */
export function projectSlug(projectPath: string): string {
  return resolve(projectPath).replace(/[^a-zA-Z0-9]/g, "-");
}

/** `~/.claude/projects/<slug>` — session transcripts, memories, session index. */
export function projectDir(projectPath: string): string {
  return join(claudeHome(), "projects", projectSlug(projectPath));
}

/** `~/.claude/projects/<slug>/memory` — one markdown file per remembered fact. */
export function memoryDir(projectPath: string): string {
  return join(projectDir(projectPath), "memory");
}

/** `~/.claude/projects/<slug>/sessions-index.json` — the session lookup table. */
export function sessionsIndexPath(projectPath: string): string {
  return join(projectDir(projectPath), "sessions-index.json");
}

/**
 * `~/.claude/plans` — a single flat directory shared by every project, with
 * filenames like `witty-giggling-fountain.md` that carry no project reference.
 * Attribution therefore has to come from inside the file; see the `sculptor:`
 * frontmatter block that SKILL.md instructs the agent to write.
 *
 * The directory is created lazily on first plan write, so its absence just
 * means no plans have been written yet.
 */
export function plansDir(): string {
  return join(claudeHome(), "plans");
}

/**
 * `~/.claude/tasks/session-<first8>` — todos for one session, one JSON per task.
 * Keyed by the first 8 characters of the session UUID.
 */
export function taskDirForSession(sessionId: string): string {
  return join(claudeHome(), "tasks", `session-${sessionId.slice(0, 8)}`);
}

/** `<project>/.sculptor` — the only directory Sculptor itself writes to. */
export function sculptorDir(projectPath: string): string {
  return join(resolve(projectPath), ".sculptor");
}

/** `<project>/.sculptor/notes` — the user's notes, one markdown file each. */
export function notesDir(projectPath: string): string {
  return join(sculptorDir(projectPath), "notes");
}

/** `<project>/docs` — project documentation the agent has been asked to write. */
export function docsDir(projectPath: string): string {
  return join(resolve(projectPath), "docs");
}

/**
 * Compare two filesystem paths for equality.
 *
 * Needed because sessions-index.json stores `projectPath` as it was captured at
 * session start, which may differ from the launch argument in casing or
 * separators (`C:\Dev\lab` vs `c:/dev/lab`). Windows paths are case-insensitive.
 */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => resolve(p).replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const [na, nb] = [norm(a), norm(b)];
  return process.platform === "win32"
    ? na.toLowerCase() === nb.toLowerCase()
    : na === nb;
}
