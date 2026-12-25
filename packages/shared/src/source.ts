import { z } from "zod";
import { FixEditSchema } from "./explore.js";

/** Where the problems of a scan are in the source code, and the changes for them. */

export const SourcePlaceSchema = z.object({
  /** From the top of the project. */
  file: z.string().min(1),
  line: z.number().int().positive(),
  /** A page that shows this line, when the code is on a site that has one. */
  url: z.string().nullable(),
  /** The tag or style rule as it is now. */
  code: z.string(),
  /** The same with the tested change. Null when a person has to make it. */
  changed: z.string().nullable(),
  /** Why a person has to make it, or what to check. */
  note: z.string(),
  /** False when it may be another place. */
  sure: z.boolean(),
  /** The words that the change adds. */
  words: FixEditSchema.shape.words,
});

export type SourcePlace = z.infer<typeof SourcePlaceSchema>;

export const SourceProblemSchema = z.object({
  /** An axe rule id or a probe evidence kind, as in the scan's findings. */
  problem: z.string().min(1),
  places: z.array(SourcePlaceSchema),
  /** How many of its elements were not found. */
  missing: z.number().int().nonnegative(),
});

export type SourceProblem = z.infer<typeof SourceProblemSchema>;

export const SourceReportSchema = z.object({
  /** For example "owner/project", or the name of a folder. */
  repository: z.string(),
  /** The commit that was read. Null for a folder. */
  revision: z.string().nullable(),
  /** How many files of pages, components and styles were read. */
  files: z.number().int().nonnegative(),
  /** False when some were left out because of their number or size. */
  complete: z.boolean(),
  problems: z.array(SourceProblemSchema),
  /** Everything that could be changed, for `git apply`. Empty when nothing could. */
  patch: z.string(),
});

export type SourceReport = z.infer<typeof SourceReportSchema>;

/** What a scan knows about the code of its website. */
export const SourceStateSchema = z.object({
  state: z.enum(["NONE", "READING", "READY", "FAILED"]),
  /** The repository that was asked for last. Empty when there was none. */
  repository: z.string(),
  error: z.string().nullable(),
  report: SourceReportSchema.nullable(),
});

export type SourceState = z.infer<typeof SourceStateSchema>;
