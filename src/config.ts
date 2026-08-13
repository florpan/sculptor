/**
 * Per-project configuration: `<project>/.sculptor/config.json`
 *
 * Everything here is optional. The only interesting field is `linkRoots`, which
 * teaches Sculptor where wikilink targets live outside the memory folder without
 * teaching it anything about the systems that own them.
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { sessionStoreDbPath } from "./copilotPaths.ts";
import { claudeHome, sculptorDir } from "./paths.ts";
import type { AgentMode, Config, LinkRoot } from "./types.ts";

/**
 * Resolve which agent's on-disk conventions to read.
 *
 * Precedence: an explicit `.sculptor/config.json` `agentMode` field always
 * wins (both directories can legitimately exist on one machine if the user
 * runs both agents). Otherwise probe the filesystem: prefer Copilot mode only
 * when `~/.copilot/session-store.db` exists and `~/.claude` does not — when
 * both exist, default to `claude` to keep prior behaviour unchanged for
 * existing Sculptor users who haven't opted in.
 */
function resolveAgentMode(raw: unknown): AgentMode {
  if (raw === "claude" || raw === "copilot") return raw;

  const hasCopilot = existsSync(sessionStoreDbPath());
  const hasClaude = existsSync(claudeHome());
  if (hasCopilot && !hasClaude) return "copilot";
  return "claude";
}

/**
 * Normalise the `linkRoots` field into a named, absolute list.
 *
 * Accepts either shape:
 *   { "SPEC": ".specs" }              -> named, preferred
 *   [".specs"]                       -> name derived from the last path segment
 *
 * Relative paths resolve against the project root so a config stays valid when
 * the repository moves. Roots that don't exist are dropped with a warning rather
 * than failing the load — a stale entry shouldn't take the whole GUI down.
 */
function normaliseLinkRoots(raw: unknown, projectPath: string, warn: (m: string) => void): LinkRoot[] {
  const entries: [string, string][] =
    Array.isArray(raw)
      ? raw.filter((v) => typeof v === "string").map((p: string) => [lastSegment(p), p])
      : raw && typeof raw === "object"
        ? Object.entries(raw as Record<string, unknown>)
            .filter(([, v]) => typeof v === "string")
            .map(([k, v]) => [k, v as string])
        : [];

  const roots: LinkRoot[] = [];
  for (const [name, rawPath] of entries) {
    const dir = isAbsolute(rawPath) ? resolve(rawPath) : resolve(join(projectPath, rawPath));
    if (!existsSync(dir)) {
      warn(`linkRoot "${name}" points at a directory that does not exist: ${dir}`);
      continue;
    }
    roots.push({ name, dir });
  }
  return roots;
}

function lastSegment(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

export function loadConfig(projectPath: string): Config {
  const warnings: string[] = [];
  const path = join(sculptorDir(projectPath), "config.json");

  let raw: any = {};
  if (existsSync(path)) {
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      warnings.push(`Ignoring malformed .sculptor/config.json: ${(err as Error).message}`);
    }
  }

  return {
    port: typeof raw.port === "number" ? raw.port : undefined,
    agentMode: resolveAgentMode(raw.agentMode),
    linkRoots: normaliseLinkRoots(raw.linkRoots, projectPath, (m) => warnings.push(m)),
    documentRoots: normaliseLinkRoots(raw.documentRoots, projectPath, (m) => warnings.push(m)),
    warnings,
  };
}

/**
 * Everything wikilinks may resolve against: linkRoots plus documentRoots
 * (deduplicated by name, linkRoots winning). A directory promoted to a panel
 * should not need declaring twice to keep its links working.
 */
export function allRoots(config: Config): LinkRoot[] {
  const seen = new Set(config.linkRoots.map((r) => r.name));
  return [...config.linkRoots, ...config.documentRoots.filter((r) => !seen.has(r.name))];
}
