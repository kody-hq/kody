/**
 * Starts a read that does not depend on the checks before it, so independent
 * D1 round trips overlap. Await the result where the read used to run: checks
 * still pass or fail in their own order, and an earlier refusal decides the
 * outcome whatever this read returns. If that refusal means the read is never
 * awaited, its rejection is not reported as unhandled.
 *
 * Only for metadata reads. Never start a decrypt, a write, or any other side
 * effect ahead of the check that guards it.
 */
export function startRead<T>(read: Promise<T>): Promise<T> {
	// The caller awaits `read` itself and gets the error there; this only keeps
	// a read abandoned by an earlier refusal from counting as unhandled.
	read.catch(() => {})
	return read
}
