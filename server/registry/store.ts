import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  registryReleaseId,
  type RegistryListing,
  type RegistryRelease,
} from "../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";

import {
  RegistryError,
  current,
  conflict,
  proposedListing,
  decision,
  type Entry,
  type Submission,
  type Audit,
} from "./moderation";
export { RegistryError, category } from "./moderation";
type Asset = { url: string; type: string; bytes: Uint8Array };
export interface Projection {
  readListing: (id: string) => Promise<RegistryListing | undefined>;
  snapshot: (release: RegistryRelease) => Promise<void>;
  listing: (id: string, listing?: RegistryListing) => Promise<void>;
}

function submissionState(item: Submission, entry: Entry) {
  return entry.retry?.action === "approve" &&
    entry.retry.submissionId === item.id
    ? "publishing"
    : item.state;
}

function status(item: Submission, entry: Entry) {
  const { id, release, source, createdAt, feedback } = item;
  return {
    id,
    source,
    createdAt,
    state: submissionState(item, entry),
    extensionId: release.id,
    releaseId: release.releaseId,
    version: release.extension.meta.version,
    feedback,
  };
}
// A single writer owns the journal for the lifetime of this service. Keep the
// reservation durable while network writes run, without an open transaction.
export function openRegistry(
  path: string,
  origin: string,
  builtins: string[],
  publish: Projection,
  recordLimit = 256 * 1024
) {
  function checkSize(data: unknown) {
    if (Buffer.byteLength(JSON.stringify(data)) > recordLimit)
      throw new RegistryError(
        413,
        "Shorten the metadata to fit the Records item limit."
      );
  }
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA locking_mode=EXCLUSIVE;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY, publisher TEXT, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS attempts(publisher TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS assets(submission TEXT, url TEXT, digest TEXT, type TEXT, bytes BLOB, public INTEGER DEFAULT 0, PRIMARY KEY(submission,url));
    CREATE INDEX IF NOT EXISTS public_assets ON assets(digest,public);
    CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY, target TEXT, payload TEXT);
    CREATE TABLE IF NOT EXISTS submissions(id TEXT PRIMARY KEY, target TEXT, release TEXT UNIQUE, bundle TEXT);
    CREATE TABLE IF NOT EXISTS uncertain(target TEXT PRIMARY KEY);
    INSERT OR IGNORE INTO uncertain SELECT id FROM entries WHERE json_extract(body,'$.retry') IS NOT NULL;
    COMMIT;
  `);
  const active = new Set<string>();
  function transaction<T>(operation: () => T) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = operation();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function get(id: string): Entry {
    const row = db.prepare("SELECT body FROM entries WHERE id=?").get(id);
    return row
      ? JSON.parse(String(row.body))
      : { id, revision: 0, submissions: [], history: [] };
  }
  function save(entry: Entry) {
    db.prepare("INSERT OR REPLACE INTO entries VALUES(?,?,?)").run(
      entry.id,
      entry.submissions[0]?.release.publisherId ?? null,
      JSON.stringify(entry)
    );
  }
  function entries(owner?: string): Entry[] {
    const rows = owner
      ? db.prepare("SELECT body FROM entries WHERE publisher=?").all(owner)
      : db
          .prepare("SELECT body FROM entries WHERE publisher IS NOT NULL")
          .all();
    return rows.map((r) => JSON.parse(String(r.body)));
  }
  function add(
    source: string,
    category: string,
    release: RegistryRelease,
    assets: Asset[]
  ) {
    const entry = get(release.id);
    if (
      entry.submissions.some(
        (s) => s.release.publisherId !== release.publisherId
      )
    )
      throw new RegistryError(
        403,
        "This listing belongs to another publisher."
      );
    const id = randomUUID();
    const archived = assets.map((asset) => {
      const digest = createHash("sha256").update(asset.bytes).digest("hex");
      return { ...asset, digest, href: origin + "/assets/" + digest };
    });
    const media = (url: string) => {
      const asset = archived.find(
        (a) => a.url === url && a.type.startsWith("image/")
      );
      if (!asset) throw new RegistryError(400, "Missing reviewed media.");
      return asset.href;
    };
    const meta = release.extension.meta;
    if (meta.icon) meta.icon = media(meta.icon);
    for (const shot of meta.screenshots ?? []) shot.src = media(shot.src);
    release.releaseId = registryReleaseId(release);
    checkSize(release);
    const previous = entry.submissions.find(
      (s) => s.release.releaseId === release.releaseId
    );
    if (previous) return status(previous, entry);
    if (entry.submissions.filter((s) => s.state === "pending").length >= 5) {
      throw new RegistryError(
        429,
        "Wait for review before submitting more versions of this extension."
      );
    }
    const item: Submission = {
      id,
      source,
      release,
      category,
      state: "pending",
      createdAt: Date.now(),
    };
    return transaction(() => {
      db.prepare("INSERT INTO submissions VALUES(?,?,?,?)").run(
        id,
        entry.id,
        release.releaseId,
        release.extension.url
      );
      for (const asset of archived)
        db.prepare(
          "INSERT OR IGNORE INTO assets(submission,url,digest,type,bytes) VALUES(?,?,?,?,?)"
        ).run(
          id,
          asset.type.startsWith("image/") ? asset.href : asset.url,
          asset.digest,
          asset.type,
          asset.bytes
        );
      entry.submissions.push(item);
      save(entry);
      return status(item, entry);
    });
  }
  function queue() {
    const review = (e: Entry) => {
      const { reviewer, at, ...retry } = e.retry ?? {};
      return {
        revision: e.revision,
        editorial: e.listing?.editorial,
        history: e.history,
        ...(reviewer && { retry, reservedAt: at, reservedBy: reviewer }),
      };
    };
    return {
      items: entries().flatMap((e) => {
        const live = current(e);
        const lastId = e.history.findLast(
          (h) => h.action === "unlist"
        )?.submissionId;
        const last =
          e.submissions.find((s) => s.id === lastId) ??
          e.submissions.findLast((s) => s.state === "rejected");
        return e.submissions
          .filter((s) => s.state === "pending" || s === (live ?? last))
          .map((s) => ({
            ...s,
            state: submissionState(s, e),
            ...review(e),
            live: live?.release ?? null,
          }));
      }),
      builtins: builtins.map((id) => ({ id, ...review(get(id)) })),
    };
  }

  interface Reservation {
    target: string;
    audit: Audit;
    candidate?: Submission;
    next?: RegistryListing;
  }
  function reserveDecision(
    reviewer: string,
    input: unknown
  ): Reservation | undefined {
    const d = decision.safeParse(input).data;
    if (!d) throw new RegistryError(400, "Invalid decision.");
    const target = d.submissionId
      ? db
          .prepare("SELECT target FROM submissions WHERE id=?")
          .get(d.submissionId)?.target
      : d.builtinId;
    if (
      typeof target !== "string" ||
      (d.builtinId && !builtins.includes(target))
    )
      throw new RegistryError(404, "Unknown review.");
    const entry = get(target);
    const payload = JSON.stringify(d);
    const existing = db
      .prepare("SELECT payload FROM decisions WHERE id=?")
      .get(d.decisionId);
    if (existing) {
      if (existing.payload !== payload) conflict();
      if (entry.history.some((h) => h.decisionId === d.decisionId)) return;
    }
    if (
      active.has(target) ||
      entry.revision !== d.revision ||
      (entry.retry && entry.retry.decisionId !== d.decisionId)
    )
      conflict();
    const candidate = entry.submissions.find((s) => s.id === d.submissionId);
    const next = proposedListing(entry, d, candidate);
    if (next && d.action !== "reject") checkSize(next);
    const audit = entry.retry ?? { ...d, reviewer, at: Date.now() };
    if (!existing)
      transaction(() => {
        db.prepare("INSERT INTO decisions VALUES(?,?,?)").run(
          d.decisionId,
          target,
          payload
        );
        entry.retry = audit;
        save(entry);
      });
    return { target, audit, candidate, next };
  }

  async function publishDecision({
    target,
    audit,
    candidate,
    next,
  }: Reservation) {
    if (audit.action === "approve" && candidate)
      await publish.snapshot(candidate.release);
    if (audit.action !== "reject") await publish.listing(target, next);
  }

  // A publisher may have submitted another version during the network writes.
  // Commit archive visibility, author status and audit history together.
  function finishDecision({ target, audit, next }: Reservation) {
    transaction(() => {
      const latest = get(target);
      const item = latest.submissions.find((s) => s.id === audit.submissionId);
      if (item && audit.action !== "curate") {
        const states = {
          approve: "approved",
          reject: "rejected",
          unlist: "unlisted",
        } as const;
        item.state = states[audit.action];
        item.feedback = audit.feedback;
        if (audit.action === "approve") {
          db.prepare("UPDATE assets SET public=1 WHERE submission=?").run(
            item.id
          );
        }
      }
      latest.listing = next;
      latest.history.push(audit);
      latest.revision++;
      delete latest.retry;
      save(latest);
    });
  }

  async function decide(reviewer: string, input: unknown) {
    const reservation = reserveDecision(reviewer, input);
    if (!reservation) return;
    const { target } = reservation;
    active.add(target);
    try {
      await publishDecision(reservation);
      finishDecision(reservation);
    } catch (error) {
      db.prepare("INSERT OR IGNORE INTO uncertain VALUES(?)").run(target);
      throw error;
    } finally {
      active.delete(target);
    }
  }

  // A timed-out Records call may still land after a successful retry and a
  // later decision. Keep checking affected identities even after a match.
  let reconciling = false;
  let closed = false;

  async function reconcileListing(target: string) {
    if (active.has(target)) return;
    const before = get(target);
    const observed = await publish.readListing(target);
    if (closed || active.has(target)) return;
    const entry = get(target);
    // An admin may have decided while the read was in flight.
    if (
      before.revision !== entry.revision ||
      before.retry?.decisionId !== entry.retry?.decisionId
    )
      return;

    if (entry.retry) {
      // Complete a lost acknowledgement only if the public listing
      // confirms the reserved change. Otherwise leave it for admin retry.
      const audit = entry.retry;
      const candidate = entry.submissions.find(
        (s) => s.id === audit.submissionId
      );
      const next = proposedListing(entry, audit, candidate);
      if (isDeepStrictEqual(observed, next)) {
        finishDecision({ target, audit, candidate, next });
        return;
      }
    }

    // An absent committed listing means it must remain unlisted.
    if (isDeepStrictEqual(observed, entry.listing)) return;
    active.add(target);
    try {
      await publish.listing(target, entry.listing);
    } finally {
      active.delete(target);
    }
  }

  async function reconcile() {
    if (reconciling || closed) return;
    reconciling = true;
    try {
      for (const row of db.prepare("SELECT target FROM uncertain").all()) {
        if (closed) return;
        try {
          await reconcileListing(String(row.target));
        } catch {
          console.warn("Registry reconciliation failed for", row.target);
        }
      }
    } finally {
      reconciling = false;
    }
  }

  return {
    add,
    queue,
    decide,
    reconcile,
    close: () => {
      closed = true;
      db.close();
    },
    reserve(owner: string) {
      const now = Date.now();
      db.prepare("DELETE FROM attempts WHERE at<=?").run(now - 3600000);
      const count = db
        .prepare("SELECT COUNT(*) AS n FROM attempts WHERE publisher=?")
        .get(owner);
      if (Number(count?.n) >= 10)
        throw new RegistryError(
          429,
          "Submission limit reached. Try again in an hour."
        );
      db.prepare("INSERT INTO attempts VALUES(?,?)").run(owner, now);
    },
    status(owner: string, id: string | null) {
      const items = entries(owner).flatMap((e) =>
        e.submissions.filter((s) => !id || s.id === id).map((s) => status(s, e))
      );
      if (id && !items.length)
        throw new RegistryError(404, "Submission not found.");
      return { items };
    },
    asset(submission: string, url: string) {
      return db
        .prepare("SELECT type,bytes FROM assets WHERE submission=? AND url=?")
        .get(submission, url);
    },
    publicAsset(digest: string) {
      return db
        .prepare(
          "SELECT type,bytes FROM assets WHERE public=1 AND digest=? LIMIT 1"
        )
        .get(digest);
    },
    bundle(releaseId: string) {
      return db
        .prepare(
          "SELECT type,bytes FROM assets JOIN submissions ON submission=id AND url=bundle WHERE public=1 AND release=?"
        )
        .get(releaseId);
    },
  };
}
