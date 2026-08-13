/**
 * Path derivation for GitHub Copilot CLI's on-disk working files.
 *
 * Unlike Claude Code, Copilot CLI keeps no per-project directory: everything
 * lives under one shared home, and a project is identified only by matching a
 * session's recorded `cwd`/`repository` against the launch path. There is also
 * no shared plans directory — `/plan` mode has the agent write `plan.md`
 * directly into that session's own folder (confirmed empirically; see
 * SKILL.md), so plans are session-scoped rather than attributed via
 * frontmatter.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/** `~/.copilot`, or COPILOT_HOME when the user has relocated it. */
export function copilotHome(): string {
  return process.env.COPILOT_HOME?.trim() || join(homedir(), ".copilot");
}

/** `~/.copilot/session-store.db` — cross-session SQLite: sessions, turns, checkpoints. */
export function sessionStoreDbPath(): string {
  return join(copilotHome(), "session-store.db");
}

/** `~/.copilot/session-state` — one directory per session. */
export function sessionStateDir(): string {
  return join(copilotHome(), "session-state");
}

/** `~/.copilot/session-state/<id>` */
export function sessionDir(sessionId: string): string {
  return join(sessionStateDir(), sessionId);
}

/** `~/.copilot/session-state/<id>/session.db` — that session's own todos/todo_deps. */
export function sessionDbPath(sessionId: string): string {
  return join(sessionDir(sessionId), "session.db");
}

/**
 * `~/.copilot/session-state/<id>/plan.md` — written directly by the agent
 * during `/plan` mode. No shared directory, no attribution frontmatter needed:
 * the session folder itself is the attribution.
 */
export function planPath(sessionId: string): string {
  return join(sessionDir(sessionId), "plan.md");
}

/** `~/.copilot/session-state/<id>/checkpoints/index.md` */
export function checkpointsIndexPath(sessionId: string): string {
  return join(sessionDir(sessionId), "checkpoints", "index.md");
}

/** `~/.copilot/session-state/<id>/files` — persistent per-session artifacts. */
export function sessionFilesDir(sessionId: string): string {
  return join(sessionDir(sessionId), "files");
}

/**
 * Is `child` equal to or nested under `parent`? Case-insensitive on Windows,
 * separator-agnostic. Used to match a session's recorded cwd/repository
 * against the project path — Copilot has no project directory of its own, so
 * this comparison *is* the project boundary.
 */
export function isSameOrSubPath(parent: string, child: string): boolean {
  const norm = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const [np, nc] = process.platform === "win32"
    ? [norm(parent).toLowerCase(), norm(child).toLowerCase()]
    : [norm(parent), norm(child)];
  return nc === np || nc.startsWith(np + "/");
}
