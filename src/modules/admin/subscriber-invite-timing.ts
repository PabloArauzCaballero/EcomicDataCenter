/**
 * A floor under the time an invitation takes to answer, for both outcomes.
 *
 * An invitation for a new address writes a member and a token; one for an
 * address that already belongs to a customer writes nothing (it only rehearses
 * the statements). The database work therefore differs in cost by a commit and
 * some I/O, a few milliseconds, which is enough for a caller who repeats the
 * request to learn which addresses are customers (the floor reduces that
 * timing channel; it does not close the member-list one, see the controller). Rather than try to make two
 * different pieces of work cost the same, every answer waits until a fixed
 * floor (well above the slower branch) plus a bounded random jitter has passed.
 * The cost is a fraction of a second on a rare, rate-limited operation.
 */
export const INVITE_RESPONSE_FLOOR_MS = 250;
export const INVITE_RESPONSE_JITTER_MS = 50;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Waits until `floorMs` plus up to `jitterMs` of jitter have passed since `startedAtMs`. */
export async function holdUntilFloor(
  startedAtMs: number,
  options: {
    readonly floorMs?: number;
    readonly jitterMs?: number;
    readonly now?: () => number;
    readonly random?: () => number;
    readonly wait?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<void> {
  const {
    floorMs = INVITE_RESPONSE_FLOOR_MS,
    jitterMs = INVITE_RESPONSE_JITTER_MS,
    now = Date.now,
    random = Math.random,
    wait = sleep,
  } = options;
  const remaining = startedAtMs + floorMs + random() * jitterMs - now();
  if (remaining > 0) await wait(remaining);
}
