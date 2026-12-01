/**
 * The closed set of recap-only activity events.
 *
 * A sibling of `usage-event-types.ts`: these are user actions a yearly recap
 * counts that are not metered usage (nothing bills them), so they are written
 * to their own Analytics Engine dataset (`RECAP_EVENTS`) and never reach
 * billing `usage_rollups`. Kept dependency-free like the usage union.
 */

export const recapEventTypes = [
	'search',
	'package_publish',
	'app_open',
	'credential_connect',
] as const

export type RecapEventType = (typeof recapEventTypes)[number]

export function isRecapEventType(value: unknown): value is RecapEventType {
	return (
		typeof value === 'string' &&
		(recapEventTypes as ReadonlyArray<string>).includes(value)
	)
}
