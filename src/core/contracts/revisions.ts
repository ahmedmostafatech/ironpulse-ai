import { z } from "zod";
import { domainFailure, domainSuccess, type DomainResult } from "./results";

/** Nonnegative, exactly representable revision. Zero may represent an initial revision. */
export const revisionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  .brand<"Revision">();
export type Revision = z.infer<typeof revisionSchema>;

export function compareRevisions(left: Revision, right: Revision): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** A comparison contract only. Persistence must check and commit atomically in a later phase. */
export function checkRevision(expected: Revision, actual: Revision): DomainResult<Revision> {
  if (compareRevisions(expected, actual) === 0) return domainSuccess(actual);
  return domainFailure({
    code: "conflict",
    message: "The entity changed after the expected revision.",
    issues: [{
      code: "revision_mismatch",
      path: ["revision"],
      message: `Expected revision ${expected}; current revision is ${actual}.`,
    }],
  });
}
