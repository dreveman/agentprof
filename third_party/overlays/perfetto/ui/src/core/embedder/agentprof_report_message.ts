// SPDX-License-Identifier: Apache-2.0
// The message that a link in an evidence report sends to the UI. A report is a
// file that can be anywhere, and what a link shows can be too long for an
// address. So the report opens the UI in a tab, and posts the message to it.
import {z} from 'zod';
import {errResult, okResult, type Result} from '../../base/result';

/** Raise this only for changes that older versions of the UI can't read. */
export const REPORT_MESSAGE_VERSION = 1;

// Times are text, because they don't fit in a number.
const zTime = z
  .string()
  .regex(/^-?\d{1,19}$/)
  .transform(BigInt);

const HEADER_SCHEMA = z.object({
  type: z.literal('show'),
  version: z.number().int().positive(),
  /** Differs for every click. The report repeats a message until the UI answers,
   * because it can't tell when the UI is ready. */
  id: z.string().min(1).max(100),
});

const SHOW_SCHEMA = HEADER_SCHEMA.extend({
  recording: z.object({
    /** The trace ID, as in UI state files. */
    id: z.string().min(1).max(100),
    /** The name of the file, to ask for it. */
    file: z.string().min(1).max(500),
    /** The name of the bundled example, if it's one. */
    example: z.string().max(100).optional(),
    /** How to find its copy in Google Drive: what a link that was made with
     * “Share with Google Drive” has after the address, from the question mark. */
    drive: z.string().max(2000).optional(),
  }),
  /** The text of a UI state file. It's checked like any other. */
  state: z.string().optional(),
  /** An event to select in the timeline. The time tells whether the ID still
   * means the same event. */
  event: z
    .object({
      table: z.string().max(100).default('slice'),
      id: z.number().int().nonnegative(),
      ts: zTime,
      dur: zTime.optional(),
    })
    .optional(),
  /** A time range to zoom to. */
  range: z.object({start: zTime, end: zTime}).optional(),
});

/** What to show. Without a state, an event or a range, it's the recording. */
export type ShowRequest = z.infer<typeof SHOW_SCHEMA>;

/** The same, as a report writes it. */
export type ShowMessage = z.input<typeof SHOW_SCHEMA>;

export interface ReportMessage {
  readonly id: string;
  /** What to show, or a sentence that tells the user why that's not possible. */
  readonly request: Result<ShowRequest>;
}

/** Reads a posted message. Returns undefined for messages that aren't ours. */
export function parseReportMessage(data: unknown): ReportMessage | undefined {
  const message = z
    .object({perfettoIgnore: z.literal(true), agentprof: z.unknown()})
    .safeParse(data);
  if (!message.success) return undefined;
  const header = HEADER_SCHEMA.safeParse(message.data.agentprof);
  if (!header.success) return undefined;
  const {id, version} = header.data;
  if (version > REPORT_MESSAGE_VERSION) {
    return {
      id,
      request: errResult(
        'The report was made for a newer version of Agent Profiler.',
      ),
    };
  }
  const request = SHOW_SCHEMA.safeParse(message.data.agentprof);
  return {
    id,
    request: request.success
      ? okResult(request.data)
      : errResult('The link in the report is damaged.'),
  };
}

/** The answer to a message. It only says that the message arrived. Whether the
 * browser has the recording is none of the report's business. */
export const reportAnswer = (id: string) => ({
  // As in the report's own messages, so that Perfetto leaves them alone.
  perfettoIgnore: true,
  agentprof: {type: 'received', id},
});
