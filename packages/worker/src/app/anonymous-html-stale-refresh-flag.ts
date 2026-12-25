import { fnv1a32 } from '@kody-internal/shared/fnv1a.ts'
import { isolateState } from '@kody-internal/shared/isolate-state.ts'
import { anonymousHtmlStaleRefreshFlagKey } from '#universal/feature-flags/registry.ts'
import { deferWork } from '#worker/deferred-work.ts'

/**
 * The `anonymous-html-stale-refresh` flag: whether an anonymous marketing
 * page past its fresh minute is served from the shared cache while one
 * background render replaces it (`anonymous-html-edge-cache.ts`).
 *
 * Anonymous pages answer without a database read, so no request waits for
 * this flag. Each isolate reads the flag's global row in the background, at
 * most once every {@link flagTtlMs}, started by a document request and kept
 * alive past its response. Until the first read lands, after a failed read,
 * while a read has been out for longer than {@link flagReadDeadlineMs}, and
 * once the last good read is older than {@link flagMaxAgeMs}, the answer is
 * off.
 *
 * So an isolate that keeps serving documents stops acting on a switch that
 * was turned off within {@link flagTtlMs} plus {@link flagReadDeadlineMs},
 * whether the next read answers, fails or hangs.
 */
const flagTtlMs = 30_000
/**
 * A read still unanswered after this long counts as failed until a read
 * lands. Without it an isolate whose reads hang would keep its previous
 * answer for {@link flagMaxAgeMs}.
 */
const flagReadDeadlineMs = 10_000
/**
 * A value this old is no longer trusted. An isolate that served no document
 * for this long could otherwise act once more on a switch that has since
 * been turned off. Longer than the stale window, so visits a little over a
 * minute apart keep their answer between reads.
 */
const flagMaxAgeMs = 5 * 60_000

type FlagState = {
	value: { enabled: boolean; percent: number | null } | null
	/** When the read that produced `value` started. */
	valueAt: number
	/** When the latest read started; 0 before the first. */
	startedAt: number
	/**
	 * When the oldest read started since the last one that set the flag; 0
	 * while none is out. A replacement for a hung read does not move it.
	 */
	pendingSince: number
	/** Identity of the latest read; an older one that settles is ignored. */
	latest: object | null
}

const flag = isolateState<FlagState>(() => ({
	value: null,
	valueAt: 0,
	startedAt: 0,
	pendingSince: 0,
	latest: null,
}))

type FlagDatabase = Pick<D1Database, 'prepare'> &
	Partial<Pick<D1Database, 'withSession'>>

function readFlag(db: FlagDatabase): Promise<void> {
	const state = flag.current
	const startedAt = Date.now()
	state.startedAt = startedAt
	if (state.pendingSince === 0) state.pendingSince = startedAt
	const read = {}
	state.latest = read
	return (async () => {
		let value: FlagState['value'] = null
		try {
			// The primary, outside any replica session of the request that
			// happened to start this read.
			const reader = db.withSession?.('first-primary') ?? db
			const row = await reader
				.prepare(
					`SELECT enabled, rollout_percent FROM feature_flags WHERE key = ?`,
				)
				.bind(anonymousHtmlStaleRefreshFlagKey)
				.first<{ enabled: number; rollout_percent: number | null }>()
			if (row) {
				value = { enabled: row.enabled === 1, percent: row.rollout_percent }
			}
		} catch (error) {
			// A failed read means off. Permanent: a database created without
			// migrations (a test or preview database) has no flags table; that is
			// not a failed read.
			if (!String(error).includes('no such table: feature_flags')) {
				console.warn('anonymous-html-stale-refresh-flag-read-failed', {
					error: String(error),
				})
			}
		}
		// A read replaced after the interval may settle later than its
		// replacement; only the latest one sets the flag.
		if (state.latest !== read) return
		state.value = value
		state.valueAt = startedAt
		state.pendingSince = 0
	})()
}

/**
 * Whether the stale window is on for this page. Never waits. A global row
 * that is off, or no row, is off. A rollout percent selects pages by path,
 * so a page is either in or out for every visitor. Audience and user or org
 * overrides do not apply: an anonymous visitor has none.
 */
export function anonymousHtmlStaleRefreshEnabled(
	env: { APP_DB?: FlagDatabase },
	request: Request,
): boolean {
	const db = env.APP_DB
	if (!db) return false
	const state = flag.current
	const now = Date.now()
	// Workers can drop a read whose request already answered; such a read
	// never settles, so one older than the interval is started again.
	if (now - state.startedAt >= flagTtlMs) {
		// Deferred so the read outlives a response that finishes first.
		void deferWork('anonymous-html-stale-refresh-flag-read-failed', () =>
			readFlag(db),
		)
	}
	const value = state.value
	if (!value?.enabled || now - state.valueAt > flagMaxAgeMs) return false
	// A read that has not answered in time is a failed read: off. The read
	// just started above is inside its deadline, so an idle isolate answers
	// from its last good value while that read is out.
	if (
		state.pendingSince !== 0 &&
		now - state.pendingSince >= flagReadDeadlineMs
	) {
		return false
	}
	if (value.percent === null) return true
	const { pathname } = new URL(request.url)
	return (
		fnv1a32(`${anonymousHtmlStaleRefreshFlagKey}:${pathname}`) % 100 <
		value.percent
	)
}
