/**
 * CommentLayer core: the comment store and the request handler. Runtime-agnostic, so it
 * runs in Node, Cloudflare Workers, Deno, or Bun. Persistence is pluggable.
 */

export type Comment = {
  id: string;
  page: string;
  selector: string;
  x: number;
  y: number;
  px: number | null;
  py: number | null;
  /** What was clicked: its tag, a short text snippet, and the viewport size at the time. */
  tag?: string | null;
  snippet?: string | null;
  vw?: number | null;
  vh?: number | null;
  author: string;
  text: string;
  createdAt: string;
  updatedAt: string | null;
  resolved: boolean;
  version: string;
  owner: string;
  /** Vote → hashed owner tokens of the people who cast it. Only counts ever leave the store. */
  reactions?: Record<string, string[]>;
  /** Who the note is for: lowercase handles such as "jake" or "design". Writing `@jake` in the text assigns it. */
  assignees?: string[];
  /** The conversation under the note, oldest first. Replies are not notes: they have no pin and do not count in rounds. */
  replies?: Reply[];
};

/** One answer in a note's thread. `owner` is the hashed token of whoever wrote it. */
export type Reply = { id: string; author: string; text: string; createdAt: string; updatedAt: string | null; owner: string };

export const MAX_ASSIGNEES = 10;
export const MAX_REPLIES = 40;
export const MAX_REPLY_LENGTH = 2000;
const HANDLE = /^[a-z0-9][a-z0-9_-]{0,29}$/;
// An @ that follows a letter, digit or address character is part of an email address or a URL, not a mention.
const MENTION = /(^|[^A-Za-z0-9._%+\/-])@([A-Za-z0-9][A-Za-z0-9_-]{0,29})(?![A-Za-z0-9_-])/g;

/** "@Jake" becomes "jake". Anything that isn't a handle (letters, digits, dash, underscore; 30 at most) becomes "". */
export function normalizeHandle(v: unknown): string {
  if (typeof v !== "string") return "";
  const h = v.trim().replace(/^@/, "").toLowerCase();
  return HANDLE.test(h) ? h : "";
}

/** The handles mentioned in a note's text, in the order they first appear. */
export function handlesIn(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(MENTION), (m) => m[2].toLowerCase()))];
}

const handleList = (...lists: unknown[]) => [...new Set(lists.flatMap((l) => (Array.isArray(l) ? l : [])).map(normalizeHandle).filter(Boolean))].slice(0, MAX_ASSIGNEES);

export const VOTES = ["up", "down"] as const;

export type Round = { id: string; label: string; createdAt: string };

export type StoreData = { comments: Comment[]; versions: Round[] };

/** Where the data lives. Both functions see the whole dataset. */
export type Persistence = {
  load(): Promise<Partial<StoreData> | null | undefined>;
  save(data: StoreData): Promise<void>;
};

export type StoreOptions = {
  persistence: Persistence;
  /** Lets one browser edit or delete every comment after visiting `#cl-admin=<token>`. */
  adminToken?: string;
};

/** Keeps everything in memory; useful for tests and local experiments. */
export function memoryPersistence(initial: Partial<StoreData> = {}): Persistence {
  let data: StoreData = { comments: initial.comments ?? [], versions: initial.versions ?? [] };
  return {
    async load() {
      return data;
    },
    async save(next) {
      data = structuredClone(next);
    },
  };
}

export async function sha256(input: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim().length > 0 && v.length <= max ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
// A spreadsheet reads a cell that starts with = + - or @ as a formula, and a note often starts with @name.
// A leading apostrophe makes it plain text there; other readers see one extra character.
const csvCell = (v: unknown) => {
  const text = String(v ?? "");
  return `"${(typeof v === "string" && /^[=+\-@\t\r]/.test(text) ? "'" + text : text).replace(/"/g, '""')}"`;
};

export type StoreError = { error: string; status: number };
export const isStoreError = (r: unknown): r is StoreError => !!r && typeof r === "object" && "error" in (r as object);

/**
 * Loads the data once and keeps it in memory. Token arguments are already-hashed owner
 * tokens (see `sha256`); the handler does the hashing.
 */
export async function createCommentStore({ persistence, adminToken = "" }: StoreOptions) {
  const loaded = (await persistence.load()) ?? {};
  const comments: Comment[] = Array.isArray(loaded.comments) ? loaded.comments : [];
  const versions: Round[] = Array.isArray(loaded.versions) ? loaded.versions : [];

  let writing: Promise<unknown> = Promise.resolve();
  const save = () => {
    writing = writing.then(() => persistence.save({ comments, versions }));
    return writing;
  };

  const current = () => versions[versions.length - 1];
  const startRound = (label?: string | null): Round => {
    const round = { id: `r${versions.length + 1}`, label: label || `Round ${versions.length + 1}`, createdAt: new Date().toISOString() };
    versions.push(round);
    return round;
  };
  if (!versions.length) {
    const first = startRound("Round 1");
    if (comments.length) {
      first.createdAt = comments.map((c) => c.createdAt).sort()[0];
      comments.forEach((c) => {
        if (!c.version) c.version = first.id;
      });
      startRound("Round 2");
    }
    await save();
  }
  comments.forEach((c) => {
    if (!c.version) c.version = versions[0].id;
  });

  const isAdmin = (admin: string | null) => !!adminToken && admin === adminToken;
  const owns = (c: Comment, tokenHash: string | null, admin: string | null) => isAdmin(admin) || (!!tokenHash && c.owner === tokenHash);
  const pub = (c: Comment, tokenHash: string | null, admin = false) => ({
    id: c.id,
    page: c.page,
    selector: c.selector,
    x: c.x,
    y: c.y,
    px: c.px,
    py: c.py,
    tag: c.tag ?? null,
    snippet: c.snippet ?? null,
    vw: c.vw ?? null,
    vh: c.vh ?? null,
    author: c.author,
    text: c.text,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    resolved: !!c.resolved,
    version: c.version,
    assignees: c.assignees ?? [],
    replies: (c.replies ?? []).map((r) => ({
      id: r.id,
      author: r.author,
      text: r.text,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      mine: admin || (!!tokenHash && r.owner === tokenHash),
    })),
    mine: admin || (!!tokenHash && c.owner === tokenHash),
    // `mine` means "may edit", which an admin may for every note; `own` means this browser wrote it.
    own: !!tokenHash && c.owner === tokenHash,
    votes: { up: (c.reactions?.up ?? []).length, down: (c.reactions?.down ?? []).length },
    myVote: (VOTES as readonly string[]).find((v) => !!tokenHash && (c.reactions?.[v] ?? []).includes(tokenHash)) ?? null,
  });

  return {
    isAdmin,
    list(opts: { page?: string | null; version?: string | null; assignee?: string | null; tokenHash: string | null; admin: string | null }) {
      let list = opts.page ? comments.filter((c) => c.page === opts.page) : comments;
      if (opts.version) list = list.filter((c) => c.version === opts.version);
      const assignee = normalizeHandle(opts.assignee);
      if (assignee) list = list.filter((c) => (c.assignees ?? []).includes(assignee));
      return list.map((c) => pub(c, opts.tokenHash, isAdmin(opts.admin)));
    },
    csv() {
      const label = (id: string) => versions.find((v) => v.id === id)?.label ?? id;
      const rows: unknown[][] = [["id", "round", "page", "author", "createdAt", "updatedAt", "resolved", "text", "element", "snippet", "selector", "x", "y", "viewport", "assignees", "replies"]];
      comments.forEach((c) => rows.push([c.id, label(c.version), c.page, c.author, c.createdAt, c.updatedAt ?? "", c.resolved ? "yes" : "no", c.text, c.tag ?? "", c.snippet ?? "", c.selector, c.x, c.y, c.vw && c.vh ? `${c.vw}x${c.vh}` : "", (c.assignees ?? []).join(", "), (c.replies ?? []).map((r) => `${r.author}: ${r.text}`).join("\n")]));
      return rows.map((r) => r.map(csvCell).join(",")).join("\r\n");
    },
    versions() {
      return {
        current: current().id,
        versions: versions.map((v) => ({
          ...v,
          count: comments.filter((c) => c.version === v.id).length,
          open: comments.filter((c) => c.version === v.id && !c.resolved).length,
        })),
      };
    },
    async addRound(label: unknown) {
      const round = startRound(str(label, 80));
      await save();
      return round;
    },
    async renameRound(id: string, label: unknown): Promise<Round | StoreError> {
      const v = versions.find((item) => item.id === id);
      if (!v) return { error: "Not found.", status: 404 };
      const next = str(label, 80);
      if (!next) return { error: "A label is required.", status: 400 };
      v.label = next;
      await save();
      return v;
    },
    async create(body: Record<string, unknown>, tokenHash: string | null) {
      const page = str(body.page, 200);
      const selector = str(body.selector, 2000);
      const author = str(body.author, 80);
      const text = str(body.text, 4000);
      const x = num(body.x);
      const y = num(body.y);
      if (!tokenHash || !page || !selector || !author || !text || x === null || y === null) return { error: "Missing or invalid fields.", status: 400 } as StoreError;
      const now = new Date().toISOString();
      const c: Comment = { id: crypto.randomUUID(), page, selector, x, y, px: num(body.px), py: num(body.py), tag: str(body.tag, 40), snippet: str(body.snippet, 160), vw: num(body.vw), vh: num(body.vh), author, text, createdAt: now, updatedAt: null, resolved: false, version: current().id, owner: tokenHash, assignees: handleList(body.assignees, handlesIn(text)) };
      comments.push(c);
      await save();
      return pub(c, tokenHash);
    },
    async update(id: string, body: Record<string, unknown>, tokenHash: string | null, admin: string | null) {
      const c = comments.find((item) => item.id === id);
      if (!c) return { error: "Not found.", status: 404 } as StoreError;
      if (body.text !== undefined) {
        if (!owns(c, tokenHash, admin)) return { error: "Only the author can edit this comment.", status: 403 } as StoreError;
        const text = str(body.text, 4000);
        if (!text) return { error: "Comment text is required.", status: 400 } as StoreError;
        c.text = text;
        c.updatedAt = new Date().toISOString();
        // A mention added in an edit assigns; taking one out of the text does not unassign, the chip does that.
        if (body.assignees === undefined) c.assignees = handleList(c.assignees, handlesIn(text));
      }
      // Like resolving, assigning is open to everyone on the layer.
      if (body.assignees !== undefined) {
        if (!Array.isArray(body.assignees)) return { error: "Assignees must be a list of handles.", status: 400 } as StoreError;
        c.assignees = handleList(body.assignees, body.text !== undefined ? handlesIn(c.text) : []);
      }
      if (body.resolved !== undefined) c.resolved = !!body.resolved;
      await save();
      return pub(c, tokenHash, isAdmin(admin));
    },
    /** Adds an answer under a note. Like resolving, anyone on the layer may reply; an @mention in it assigns the note, as it does in an edit. */
    async reply(id: string, body: Record<string, unknown>, tokenHash: string | null) {
      const c = comments.find((item) => item.id === id);
      if (!c) return { error: "Not found.", status: 404 } as StoreError;
      const author = str(body.author, 80);
      const text = str(body.text, MAX_REPLY_LENGTH);
      if (!tokenHash || !author || !text) return { error: "Missing or invalid fields.", status: 400 } as StoreError;
      if ((c.replies ?? []).length >= MAX_REPLIES) return { error: `A note can have ${MAX_REPLIES} replies at most. Start a new note for what comes next.`, status: 409 } as StoreError;
      c.replies = [...(c.replies ?? []), { id: crypto.randomUUID(), author, text, createdAt: new Date().toISOString(), updatedAt: null, owner: tokenHash }];
      c.assignees = handleList(c.assignees, handlesIn(text));
      await save();
      return pub(c, tokenHash);
    },
    async editReply(id: string, replyId: string, body: Record<string, unknown>, tokenHash: string | null, admin: string | null) {
      const c = comments.find((item) => item.id === id);
      const r = c?.replies?.find((item) => item.id === replyId);
      if (!c || !r) return { error: "Not found.", status: 404 } as StoreError;
      if (!isAdmin(admin) && !(tokenHash && r.owner === tokenHash)) return { error: "Only the author can edit this reply.", status: 403 } as StoreError;
      const text = str(body.text, MAX_REPLY_LENGTH);
      if (!text) return { error: "Reply text is required.", status: 400 } as StoreError;
      r.text = text;
      r.updatedAt = new Date().toISOString();
      c.assignees = handleList(c.assignees, handlesIn(text));
      await save();
      return pub(c, tokenHash, isAdmin(admin));
    },
    async removeReply(id: string, replyId: string, tokenHash: string | null, admin: string | null) {
      const c = comments.find((item) => item.id === id);
      const r = c?.replies?.find((item) => item.id === replyId);
      if (!c || !r) return { error: "Not found.", status: 404 } as StoreError;
      if (!isAdmin(admin) && !(tokenHash && r.owner === tokenHash)) return { error: "Only the author can delete this reply.", status: 403 } as StoreError;
      c.replies = (c.replies ?? []).filter((item) => item.id !== replyId);
      await save();
      return pub(c, tokenHash, isAdmin(admin));
    },
    /** Casts, switches, or withdraws a vote. One vote per person; up and down are exclusive. */
    async vote(id: string, vote: unknown, tokenHash: string | null) {
      const c = comments.find((item) => item.id === id);
      if (!c) return { error: "Not found.", status: 404 } as StoreError;
      if (!tokenHash) return { error: "Missing token.", status: 400 } as StoreError;
      if (typeof vote !== "string" || !(VOTES as readonly string[]).includes(vote)) return { error: "Unknown vote.", status: 400 } as StoreError;
      c.reactions = c.reactions ?? {};
      const had = (c.reactions[vote] ?? []).includes(tokenHash);
      for (const v of VOTES) c.reactions[v] = (c.reactions[v] ?? []).filter((t) => t !== tokenHash);
      if (!had) c.reactions[vote] = [...(c.reactions[vote] ?? []), tokenHash];
      await save();
      return pub(c, tokenHash);
    },
    async remove(id: string, tokenHash: string | null, admin: string | null) {
      const index = comments.findIndex((item) => item.id === id);
      if (index === -1) return { error: "Not found.", status: 404 } as StoreError;
      if (!owns(comments[index], tokenHash, admin)) return { error: "Only the author can delete this comment.", status: 403 } as StoreError;
      comments.splice(index, 1);
      await save();
      return null;
    },
  };
}

export type CommentStore = Awaited<ReturnType<typeof createCommentStore>>;

export type HandlerOptions = {
  /** Path prefix the handler is mounted at, stripped before routing. */
  base?: string;
  /** Adds permissive CORS headers so the browser extension and cross-origin embeds can call it. */
  cors?: boolean;
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Comment-Token, X-Comment-Admin",
  "Access-Control-Max-Age": "86400",
};

/**
 * Routes, relative to `base` (the overlay's `data-api`):
 * GET/POST comments · PATCH/DELETE comments/:id · POST comments/:id/vote · POST comments/:id/replies · PATCH/DELETE comments/:id/replies/:rid · GET comments.csv ·
 * GET/POST versions · PATCH versions/:id
 *
 * `getStore` is called per request so a runtime without a persistent process (a Worker) can
 * reload from storage each time; a long-lived server passes `() => store`.
 */
export function createHandler(getStore: () => CommentStore | Promise<CommentStore>, { base = "/api/commentlayer", cors = false }: HandlerOptions = {}) {
  const extra = cors ? CORS : {};
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache", ...extra } });

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: extra });
    const store = await getStore();
    const url = new URL(req.url);
    const rel = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : url.pathname;
    const parts = rel.split("/").filter(Boolean);
    const rawToken = req.headers.get("x-comment-token");
    const tokenHash = rawToken ? await sha256(rawToken) : null;
    const admin = req.headers.get("x-comment-admin");
    const body = async () => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    const [head, id, action, sub] = parts;

    if (head === "comments.csv" && req.method === "GET") {
      return new Response(store.csv(), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="comments.csv"', "Cache-Control": "no-cache", ...extra } });
    }
    if (head === "versions") {
      if (req.method === "GET" && !id) return json(store.versions());
      if (req.method === "POST" && !id) {
        if (!store.isAdmin(admin)) return json({ error: "Only the admin can start a new round." }, 403);
        return json(await store.addRound((await body()).label), 201);
      }
      if (req.method === "PATCH" && id) {
        if (!store.isAdmin(admin)) return json({ error: "Only the admin can rename a round." }, 403);
        const r = await store.renameRound(id, (await body()).label);
        return isStoreError(r) ? json({ error: r.error }, r.status) : json(r);
      }
    }
    if (head === "comments") {
      if (req.method === "GET" && !id) return json(store.list({ page: url.searchParams.get("page"), version: url.searchParams.get("version"), assignee: url.searchParams.get("assignee"), tokenHash, admin }));
      if (req.method === "POST" && !id) {
        const r = await store.create(await body(), tokenHash);
        return isStoreError(r) ? json({ error: r.error }, r.status) : json(r, 201);
      }
      if (id && action === "replies") {
        const done = (r: unknown) => (isStoreError(r) ? json({ error: r.error }, r.status) : json(r, req.method === "POST" ? 201 : 200));
        if (req.method === "POST" && !sub) return done(await store.reply(id, await body(), tokenHash));
        if (req.method === "PATCH" && sub) return done(await store.editReply(id, sub, await body(), tokenHash, admin));
        if (req.method === "DELETE" && sub) return done(await store.removeReply(id, sub, tokenHash, admin));
      }
      if (req.method === "POST" && id && action === "vote") {
        const r = await store.vote(id, (await body()).vote, tokenHash);
        return isStoreError(r) ? json({ error: r.error }, r.status) : json(r);
      }
      if (req.method === "PATCH" && id) {
        const r = await store.update(id, await body(), tokenHash, admin);
        return isStoreError(r) ? json({ error: r.error }, r.status) : json(r);
      }
      if (req.method === "DELETE" && id) {
        const r = await store.remove(id, tokenHash, admin);
        return isStoreError(r) ? json({ error: r.error }, r.status) : new Response(null, { status: 204, headers: extra });
      }
    }
    return json({ error: "Not found." }, 404);
  };
}
