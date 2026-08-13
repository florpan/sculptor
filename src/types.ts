/** The shape the scanner produces and the UI renders. */

/** A directory, outside the memory folder, that also holds wikilink targets. */
export interface LinkRoot {
  /** Short display name, e.g. "WM" — shown as the link prefix. */
  name: string;
  /** Absolute path to the directory. */
  dir: string;
}

/** Which agent's on-disk conventions to read: `~/.claude` or `~/.copilot`. */
export type AgentMode = "claude" | "copilot";

export interface Config {
  port?: number;
  /**
   * Forces the agent mode instead of auto-detecting it. Set via
   * `.sculptor/config.json`'s `agentMode` field.
   */
  agentMode?: AgentMode;
  linkRoots: LinkRoot[];
  /**
   * Like linkRoots, but indexed: each entry becomes its own panel in the GUI,
   * listing every markdown document under the directory. Also participates in
   * link resolution, so a documentRoot never needs declaring as a linkRoot too.
   */
  documentRoots: LinkRoot[];
  warnings: string[];
}

/**
 * A `[[wikilink]]` and what it resolved to.
 *
 * `internal` — another memory in this project's memory folder.
 * `external` — a file in a declared linkRoot; owned by some other system.
 * `unresolved` — found nowhere, which now genuinely means broken.
 */
export interface MemoryLink {
  name: string;
  status: "internal" | "external" | "unresolved";
  /** linkRoot name for external links, e.g. "WM". */
  root?: string;
  /** Absolute path of the resolved target, for display. */
  path?: string;
}

/** A document opened by following an external wikilink. */
export interface LinkedDocument {
  name: string;
  root: string;
  title: string;
  path: string;
  body: string;
  /** Wikilinks inside this document, resolved the same way. */
  links: MemoryLink[];
}

/** Everything Sculptor knows about one project at one moment. */
export interface State {
  project: ProjectInfo;
  /** Which agent's conventions this scan was read with. */
  agentMode: AgentMode;
  scannedAt: string;
  /** Declared link roots, so the UI can explain where external links point. */
  linkRoots: LinkRoot[];
  /** One entry per documentRoot: a named panel of that directory's documents. */
  docRoots: { name: string; docs: Doc[] }[];
  memories: Memory[];
  todos: Todo[];
  plans: Plan[];
  docs: Doc[];
  sessions: SessionSummary[];
  notes: Note[];
  /** Plans in ~/.claude/plans with no `sculptor:` block — surfaced, not dropped. */
  unattributedPlans: Plan[];
  /** Non-fatal problems (unreadable file, malformed JSON) worth showing rather than hiding. */
  warnings: string[];
}

export interface ProjectInfo {
  path: string;
  /** Claude mode only: the path-slug directory name. Empty string in Copilot mode. */
  slug: string;
  name: string;
  /**
   * Claude mode: false when ~/.claude/projects/<slug> does not exist.
   * Copilot mode: false when no session's cwd/repository matches this project.
   * Either way: no sessions recorded here yet.
   */
  hasClaudeDir: boolean;
}

/** A remembered fact: ~/.claude/projects/<slug>/memory/<name>.md */
export interface Memory {
  file: string;
  path: string;
  name: string;
  description: string;
  /** user | feedback | project | reference, per the memory convention. */
  type: string;
  originSessionId?: string;
  /** Distinct [[wikilinks]] in the body, each resolved to a target. */
  links: MemoryLink[];
  body: string;
  modified: string;
}

/** A task: ~/.claude/tasks/session-<first8>/<id>.json */
export interface Todo {
  id: string;
  subject: string;
  description: string;
  status: string;
  blocks: string[];
  blockedBy: string[];
  /** Which session created it — todos are stored per session, not per project. */
  sessionId: string;
  sessionSummary?: string;
  modified: string;
}

/** A plan: ~/.claude/plans/<random-words>.md */
export interface Plan {
  file: string;
  path: string;
  title: string;
  /** From the `sculptor:` frontmatter block; absent means unattributed. */
  project?: string;
  sessionId?: string;
  created?: string;
  body: string;
  modified: string;
}

/** A project doc: <project>/docs/**\/*.md */
export interface Doc {
  /** Path relative to the docs directory, e.g. "adr/0001-storage.md". */
  file: string;
  path: string;
  title: string;
  body: string;
  modified: string;
}

/** One entry from sessions-index.json. */
export interface SessionSummary {
  sessionId: string;
  summary: string;
  firstPrompt: string;
  messageCount: number;
  gitBranch: string;
  created: string;
  modified: string;
  /** Copilot mode only: number of checkpoints recorded for this session. */
  checkpointCount?: number;
}

/** A note the user wrote: <project>/.sculptor/notes/<file>.md */
export interface Note {
  file: string;
  path: string;
  title: string;
  body: string;
  created: string;
  modified: string;
}
