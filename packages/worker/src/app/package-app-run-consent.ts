import * as Clock from 'effect/Clock'
import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import {
	packageAppRunConsentRequiredHeader,
	packageAppRunConsentUrl,
} from '#worker/app-visit/run-consent-url.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'

/** Check whether a signed-in nonmember still needs to confirm "Run as me". */
export const needsPackageAppRunConsent = Effect.fn(
	'package-app-run-consent.needsPackageAppRunConsent',
)(function* (input: {
	db: D1Database
	packageId: string
	visitor: Pick<RuntimePackageAppVisitor, 'userId' | 'role'> | null
}) {
	const { db, packageId, visitor } = input
	if (!visitor || visitor.role !== null) return false
	// Read from D1 on each outside visit, including visits with a cached access
	// ticket. Removing approval takes effect on the next request.
	const approved = yield* d1(
		'package-app-run-consent.needsPackageAppRunConsent.first',
		() =>
			db
				.prepare(
					'SELECT 1 FROM package_app_run_consents WHERE person_id = ? AND package_id = ?',
				)
				.bind(visitor.userId, packageId)
				.first(),
	).pipe(Effect.mapError(outboundCause))
	return approved === null
})

export const needsPackageAppRunConsentForPerson = Effect.fn(
	'package-app-run-consent.needsPackageAppRunConsentForPerson',
)(function* (input: {
	db: D1Database
	packageId: string | null
	ownerId: OwnerId
	personId: PersonId
}) {
	const { db, packageId, ownerId, personId } = input
	const binding = yield* legacy('repo.loadOrgBindingForOrg', () =>
		loadOrgBindingForOrg(db, personId, ownerId),
	)
	if (!packageId) return !binding?.role
	return yield* needsPackageAppRunConsent({
		db,
		packageId,
		visitor: { userId: personId, role: binding?.role ?? null },
	})
})

export const approvePackageAppRun = Effect.fn(
	'package-app-run-consent.approvePackageAppRun',
)(function* (db: D1Database, personId: PersonId, packageId: string) {
	return yield* Effect.gen(function* () {
		const target = db
			.prepare(
				`INSERT INTO package_app_run_consents (person_id, package_id, approved_at)
			 VALUES (?, ?, ?) ON CONFLICT (person_id, package_id) DO NOTHING`,
			)
			.bind(
				personId,
				packageId,
				new Date(yield* Clock.currentTimeMillis).toISOString(),
			)
		return yield* d1('package-app-run-consent.approvePackageAppRun.run', () =>
			target.run(),
		).pipe(Effect.mapError(outboundCause))
	})
})

export const removePackageAppRunApproval = Effect.fn(
	'package-app-run-consent.removePackageAppRunApproval',
)(function* (db: D1Database, personId: PersonId, packageId: string) {
	return yield* d1(
		'package-app-run-consent.removePackageAppRunApproval.run',
		() =>
			db
				.prepare(
					'DELETE FROM package_app_run_consents WHERE person_id = ? AND package_id = ?',
				)
				.bind(personId, packageId)
				.run(),
	).pipe(Effect.mapError(outboundCause))
})

export const listPackageAppRunApprovals = Effect.fn(
	'package-app-run-consent.listPackageAppRunApprovals',
)(function* (db: D1Database, personId: PersonId) {
	const { results } = yield* d1(
		'package-app-run-consent.listPackageAppRunApprovals.all',
		() =>
			db
				.prepare(
					`SELECT p.id AS packageId, p.name AS name, o.slug AS publisher,
			        COALESCE(NULLIF(trim(o.display_name), ''), o.slug) AS publisherName
			 FROM package_app_run_consents c
			 JOIN saved_packages p ON p.id = c.package_id${andLiveDeletedAtSql('p')}
			 JOIN orgs o ON o.id = p.user_id${andLiveDeletedAtSql('o')}
			 WHERE c.person_id = ?
			 ORDER BY c.approved_at DESC, p.id`,
				)
				.bind(personId)
				.all<{
					packageId: string
					name: string
					publisher: string
					publisherName: string
				}>(),
	).pipe(Effect.mapError(outboundCause))
	return results
})

export function packageAppRunConsentResponse(input: {
	request: Request
	baseUrl: string
	packagePath: { username: string; kodyId: string; restPath: string }
	/** Force a 403 instead of redirecting an otherwise eligible GET navigation. */
	noRedirect?: boolean
	fromAppHost?: boolean
}) {
	const { request, baseUrl, packagePath } = input
	const headers = {
		'Cache-Control': 'private, no-store',
		[packageAppRunConsentRequiredHeader]: 'required',
	}
	const fetchMode = request.headers.get('Sec-Fetch-Mode')
	const navigation =
		fetchMode === null
			? request.headers.get('Accept')?.includes('text/html')
			: fetchMode === 'navigate'
	if (
		!input.noRedirect &&
		request.method === 'GET' &&
		navigation &&
		!request.headers.has('Upgrade')
	) {
		const location = packageAppRunConsentUrl({
			baseUrl,
			packagePath,
			search: new URL(request.url).search,
			fromAppHost: input.fromAppHost,
		})
		return new Response(null, {
			status: 302,
			headers: {
				...headers,
				Location: location.toString(),
				'Referrer-Policy': 'no-referrer',
			},
		})
	}
	return Response.json(
		{
			error: 'app_run_confirmation_required',
			message:
				'This app needs confirmation before it can run on your Kody account.',
		},
		{ status: 403, headers },
	)
}
