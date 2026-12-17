import * as z from "zod/v4";
import {
  parseRegistryListing,
  type RegistryListing,
  type RegistryRelease,
} from "../../packages/seed-bible/seed-bible/managers/extensionRegistrySchema";

export class RegistryError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}
export const category = z.enum([
  "study",
  "visual",
  "games",
  "media",
  "tools",
  "other",
]);
export const decision = z
  .strictObject({
    decisionId: z.uuid(),
    submissionId: z.uuid().optional(),
    builtinId: z.string().min(1).optional(),
    revision: z.int().nonnegative(),
    action: z.enum(["approve", "reject", "unlist", "curate"]),
    feedback: z.string().trim().max(4000).optional(),
    notes: z.string().trim().max(4000).optional(),
    editorial: z
      .strictObject({
        category,
        feature: z
          .strictObject({
            rank: z.int().nonnegative(),
            copy: z.record(z.string().min(1), z.string().trim().min(1)),
            artwork: z.string(),
          })
          .optional(),
      })
      .optional(),
  })
  .refine((d) => !!d.submissionId !== !!d.builtinId);
type Decision = z.infer<typeof decision>;
export type Audit = Decision & { reviewer: string; at: number };
export type Submission = {
  id: string;
  source: string;
  category: string;
  createdAt: number;
  release: RegistryRelease;
  state: "pending" | "approved" | "rejected" | "unlisted";
  feedback?: string;
};
export interface Entry {
  id: string;
  revision: number;
  submissions: Submission[];
  history: Audit[];
  listing?: RegistryListing;
  retry?: Audit;
}
export function current(entry: Entry) {
  const listing = entry.listing;
  return listing?.kind === "hosted"
    ? entry.submissions.find((s) => s.release.releaseId === listing.releaseId)
    : undefined;
}
export function conflict(): never {
  throw new RegistryError(
    409,
    "This review changed. Refresh the queue before deciding."
  );
}

export function proposedListing(
  entry: Entry,
  d: Decision,
  candidate?: Submission
): RegistryListing | undefined {
  if (d.action === "reject") {
    if (!candidate || candidate.state !== "pending") conflict();
    if (!d.feedback)
      throw new RegistryError(400, "Provide feedback for the publisher.");
    return entry.listing;
  }
  if (d.action === "unlist") {
    if (!entry.listing || current(entry) !== candidate) conflict();
    return undefined;
  }
  if (d.action === "approve") {
    if (
      !candidate ||
      !(
        candidate.state === "pending" ||
        (candidate.state === "unlisted" && !entry.listing)
      )
    )
      conflict();
  } else if (current(entry) !== candidate || !d.editorial) conflict();
  const editorial = d.editorial ??
    entry.listing?.editorial ?? { category: candidate?.category };
  const base = { schemaVersion: 1, id: entry.id, editorial };
  const meta = candidate?.release.extension.meta;
  const listing = parseRegistryListing(
    candidate && meta
      ? {
          ...base,
          kind: "hosted",
          publisherId: candidate.release.publisherId,
          releaseId: candidate.release.releaseId,
          version: meta.version,
          translations: meta.translations,
          ...(meta.icon ? { icon: meta.icon } : {}),
        }
      : { ...base, kind: "builtin" }
  );
  if (!listing)
    throw new RegistryError(
      400,
      "Check the category, English feature copy and HTTPS artwork URL."
    );
  return listing;
}
