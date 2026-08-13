/**
 * The Sculptor server: serves the page, exposes the scanned state, accepts notes,
 * and pushes an event whenever anything on disk changes.
 *
 * Bound to 127.0.0.1 only. It reads the contents of the user's memories, plans and
 * project docs, so it must never be reachable from the network.
 */

import { existsSync, mkdirSync, watch, type FSWatcher } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { allRoots, loadConfig } from "./config.ts";
import { sessionStateDir, sessionStoreDbPath } from "./copilotPaths.ts";
import {
  claudeHome,
  docsDir,
  notesDir,
  plansDir,
  projectDir,
  sculptorDir,
} from "./paths.ts";
import { buildLinkContext, readLinkedDocument, scan } from "./scan.ts";
import { scanCopilot } from "./scanCopilot.ts";
import type { State } from "./types.ts";

const DEFAULT_PORT = 4600;
const PUBLIC_DIR = join(import.meta.dir, "..", "public");

// ---------------------------------------------------------------------------
// Startup configuration
// ---------------------------------------------------------------------------

const projectPath = resolve(process.argv[2] ?? process.cwd());

// Reloaded on every request so editing .sculptor/config.json takes effect
// without a restart — adding a linkRoot shouldn't cost you the server.
let config = loadConfig(projectPath);
const port = Number(process.env.SCULPTOR_PORT) || config.port || DEFAULT_PORT;

/** Dispatch to the right scanner based on the resolved agent mode. */
function runScan(cfg: ReturnType<typeof loadConfig>): Promise<State> {
  return cfg.agentMode === "copilot" ? scanCopilot(projectPath, cfg) : scan(projectPath, cfg);
}

// ---------------------------------------------------------------------------
// Change detection
//
// Watchers give an immediate response; the interval is a safety net that also
// picks up directories created after startup (a project's first plan, first doc,
// or first memory all create their parent directory lazily).
// ---------------------------------------------------------------------------

const clients = new Set<(data: string) => void>();
let lastSignature = "";
let debounce: ReturnType<typeof setTimeout> | null = null;

async function checkForChanges(): Promise<void> {
  try {
    config = loadConfig(projectPath);
    const state = await runScan(config);
    const signature = JSON.stringify(state, (key, value) =>
      key === "scannedAt" ? undefined : value,
    );
    if (signature === lastSignature) return;
    lastSignature = signature;
    const payload = `data: ${JSON.stringify({ type: "changed", at: state.scannedAt })}\n\n`;
    for (const send of clients) send(payload);
  } catch (err) {
    console.error("! Scan failed:", (err as Error).message);
  }
}

function scheduleCheck(): void {
  if (debounce) clearTimeout(debounce);
  debounce = setTimeout(() => void checkForChanges(), 250);
}

/** Directories worth watching. Missing ones are retried as they appear. */
function watchTargets(): string[] {
  const common = [
    notesDir(projectPath),
    docsDir(projectPath),
    sculptorDir(projectPath), // config.json
    // documentRoots are panels, so they update live like everything else.
    ...config.documentRoots.map((r) => r.dir),
  ];

  if (config.agentMode === "copilot") {
    // session-store.db and each session's session.db/plan.md change on every
    // turn; watching the whole session-state tree covers all of it without
    // needing to know which session ids matter ahead of time.
    return [...common, sessionStateDir()];
  }

  return [
    projectDir(projectPath), // memories and session transcripts
    plansDir(),
    join(claudeHome(), "tasks"),
    ...common,
  ];
  // linkRoots stay deliberately absent: they belong to other systems, can be
  // enormous, and only the individual files a link names are ever read.
}

const watchers = new Map<string, FSWatcher>();

function syncWatchers(): void {
  for (const dir of watchTargets()) {
    if (watchers.has(dir) || !existsSync(dir)) continue;
    try {
      const watcher = watch(dir, { recursive: true }, scheduleCheck);
      watcher.on("error", () => {
        watcher.close();
        watchers.delete(dir);
      });
      watchers.set(dir, watcher);
    } catch {
      // Unwatchable directory (permissions, or a platform without recursive
      // watch) — the polling interval still covers it.
    }
  }
}

syncWatchers();
setInterval(syncWatchers, 15_000);
setInterval(() => void checkForChanges(), 4_000);

// ---------------------------------------------------------------------------
// Note writing — the only place Sculptor modifies the filesystem
// ---------------------------------------------------------------------------

function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "note"
  );
}

async function createNote(title: string, body: string): Promise<string> {
  const dir = notesDir(projectPath);
  mkdirSync(dir, { recursive: true });

  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const path = join(dir, `${stamp}-${slugify(title)}.md`);

  const frontmatter = [
    "---",
    `title: ${JSON.stringify(title)}`,
    `created: ${now.toISOString()}`,
    "---",
    "",
  ].join("\n");

  await writeFile(path, frontmatter + body.trim() + "\n", "utf8");
  return path;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  // The default 10s idle timeout closes long-lived SSE streams. 255 is the
  // maximum Bun accepts; the heartbeat below keeps traffic flowing regardless.
  idleTimeout: 255,

  async fetch(req) {
    const url = new URL(req.url);

    if (url.pathname === "/api/state") {
      config = loadConfig(projectPath);
      return json(await runScan(config));
    }

    // Optional user theme: <project>/.sculptor/theme.css. Always answered with
    // CSS — empty when absent — so the page can link it unconditionally.
    if (url.pathname === "/theme.css") {
      const themePath = join(sculptorDir(projectPath), "theme.css");
      return new Response(existsSync(themePath) ? Bun.file(themePath) : "", {
        headers: { "content-type": "text/css", "cache-control": "no-store" },
      });
    }

    // Open one document from a link root. Addressed by (root, name) rather than
    // by path, so a crafted URL cannot reach outside the declared directories.
    if (url.pathname === "/api/link") {
      const root = url.searchParams.get("root") ?? "";
      const name = url.searchParams.get("name") ?? "";
      config = loadConfig(projectPath);
      const ctx = await buildLinkContext(projectPath, allRoots(config));
      const doc = await readLinkedDocument(root, name, ctx);
      return doc ? json(doc) : json({ error: `No document "${name}" in root "${root}"` }, 404);
    }

    if (url.pathname === "/api/notes" && req.method === "POST") {
      let payload: any;
      try {
        payload = await req.json();
      } catch {
        return json({ error: "Body must be JSON" }, 400);
      }
      const title = String(payload?.title ?? "").trim();
      const body = String(payload?.body ?? "").trim();
      if (!title && !body) return json({ error: "A note needs a title or a body" }, 400);

      const path = await createNote(title || body.split("\n")[0]!.slice(0, 60), body);
      scheduleCheck();
      return json({ ok: true, path });
    }

    if (url.pathname === "/api/events") {
      let send: (data: string) => void;
      let heartbeat: ReturnType<typeof setInterval>;
      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder();
          send = (data) => {
            try {
              controller.enqueue(encoder.encode(data));
            } catch {
              clients.delete(send);
              clearInterval(heartbeat);
            }
          };
          clients.add(send);
          send(`data: ${JSON.stringify({ type: "hello" })}\n\n`);
          // An idle SSE stream is indistinguishable from a dead one, and the
          // server drops it — which the browser reports as a failed request
          // before silently reconnecting. A periodic comment keeps it open.
          heartbeat = setInterval(() => send(": keepalive\n\n"), 20_000);
        },
        cancel() {
          clients.delete(send);
          clearInterval(heartbeat);
        },
      });
      return new Response(stream, {
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        },
      });
    }

    // Static: the single page and nothing else.
    const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    const path = join(PUBLIC_DIR, file);
    if (!path.startsWith(PUBLIC_DIR) || !existsSync(path)) {
      return new Response("Not found", { status: 404 });
    }
    return new Response(Bun.file(path), { headers: { "cache-control": "no-store" } });
  },
});

console.log(`\n  Sculptor — ${projectPath}`);
console.log(`  http://localhost:${server.port}\n`);

void checkForChanges();
