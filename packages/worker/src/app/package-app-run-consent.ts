import { retryAuthorizationRead } from '#worker/authorization/d1-read-retry.ts'
import type {
	OwnerId,
	PersonId,
} from '@kody-internal/shared/owner-person-ids.ts'
import { packageAppStateId } from '@kody-internal/shared/package-app-id.ts'
import type { RuntimePackageAppVisitor } from '@kody-internal/shared/runtime-worker.ts'
import {
	packageAppRunConsentRequiredHeader,
	packageAppRunConsentUrl,
} from '#worker/app-visit/run-consent-url.ts'
import { andLiveDeletedAtSql } from '#worker/soft-delete/live-sql.ts'
import { loadOrgBindingForOrg } from '#worker/orgs/repo.ts'

/** Check whether a signed-in nonmember still needs to confirm "Run as me". */
export async function needsPackageAppRunConsent(input: {
	db: D1Database
	packageId: string
	/** The app of the package being run; omitted is its `default` app. */
	appId?: string | null
	visitor: Pick<RuntimePackageAppVisitor, 'userId' | 'role'> | null
}) {
	const { db, packageId, visitor } = input
	if (!visitor || visitor.role !== null) return false
	// Read from D1 on each outside visit, including visits with a cached access
	// ticket. Removing approval takes effect on the next request.
	const appId = packageAppStateId(input.appId)
	const approved = await retryAuthorizationRead(() =>
		appId
			? db
					.prepare(
						'SELECT 1 FROM package_named_app_run_consents WHERE person_id = ? AND package_id = ? AND app_id = ?',
					)
					.bind(visitor.userId, packageId, appId)
					.first()
			: db
					.prepare(
						'SELECT 1 FROM package_app_run_consents WHERE person_id = ? AND package_id = ?',
					)
					.bind(visitor.userId, packageId)
					.first(),
	)
	return approved === null
}

export async function needsPackageAppRunConsentForPerson(input: {
	db: D1Database
	packageId: string | null
	appId?: string | null
	ownerId: OwnerId
	personId: PersonId
}) {
	const { db, packageId, ownerId, personId } = input
	const binding = await loadOrgBindingForOrg(db, personId, ownerId)
	if (!packageId) return !binding?.role
	return needsPackageAppRunConsent({
		db,
		packageId,
		appId: input.appId,
		visitor: { userId: personId, role: binding?.role ?? null },
	})
}

export function approvePackageAppRun(
	db: D1Database,
	personId: PersonId,
	packageId: string,
	appId?: string | null,
) {
	const namedAppId = packageAppStateId(appId)
	const approvedAt = new Date().toISOString()
	// The `default` app keeps the table it always had; named apps have their own.
	return namedAppId
		? db
				.prepare(
					`INSERT INTO package_named_app_run_consents (person_id, package_id, app_id, approved_at)
					 VALUES (?, ?, ?, ?) ON CONFLICT (person_id, package_id, app_id) DO NOTHING`,
				)
				.bind(personId, packageId, namedAppId, approvedAt)
				.run()
		: db
				.prepare(
					`INSERT INTO package_app_run_consents (person_id, package_id, approved_at)
					 VALUES (?, ?, ?) ON CONFLICT (person_id, package_id) DO NOTHING`,
				)
				.bind(personId, packageId, approvedAt)
				.run()
}

export function removePackageAppRunApproval(
	db: D1Database,
	personId: PersonId,
	packageId: string,
	appId?: string | null,
) {
	const namedAppId = packageAppStateId(appId)
	return namedAppId
		? db
				.prepare(
					'DELETE FROM package_named_app_run_consents WHERE person_id = ? AND package_id = ? AND app_id = ?',
				)
				.bind(personId, packageId, namedAppId)
				.run()
		: db
				.prepare(
					'DELETE FROM package_app_run_consents WHERE person_id = ? AND package_id = ?',
				)
				.bind(personId, packageId)
				.run()
}

export async function listPackageAppRunApprovals(
	db: D1Database,
	personId: PersonId,
) {
	const { results } = await db
		.prepare(
			`SELECT p.id AS packageId, c.app_id AS appId, p.name AS name, o.slug AS publisher,
			        COALESCE(NULLIF(trim(o.display_name), ''), o.slug) AS publisherName
			 FROM (
			   SELECT person_id, package_id, '' AS app_id, approved_at
			   FROM package_app_run_consents
			   UNION ALL
			   SELECT person_id, package_id, app_id, approved_at
			   FROM package_named_app_run_consents
			 ) c
			 JOIN saved_packages p ON p.id = c.package_id${andLiveDeletedAtSql('p')}
			 JOIN orgs o ON o.id = p.user_id${andLiveDeletedAtSql('o')}
			 WHERE c.person_id = ?
			 ORDER BY c.approved_at DESC, p.id, c.app_id`,
		)
		.bind(personId)
		.all<{
			packageId: string
			/** `''` for the package's `default` app. */
			appId: string
			name: string
			publisher: string
			publisherName: string
		}>()
	return results
}

export function packageAppRunConsentResponse(input: {
	request: Request
	baseUrl: string
	packagePath: {
		username: string
		kodyId: string
		appId?: string | null
		restPath: string
	}
	/** Force a 403 instead of redirecting an otherwise eligible GET navigation. */
	noRedirect?: boolean
	fromAppHost?: boolean
}) {
	const { request, baseUrl, packagePath } = input
	const headers = {
		'Cache-Control': 'private, no-store',
		[packageAppRunConsentRequiredHeader]: 'required',
	}
	// The Kody wrapper only allows this app origin. If consent changes after
	// launch, a redirect back to Kody would leave the inner frame blank.
	if (request.headers.get('Sec-Fetch-Dest') === 'iframe') {
		return new Response(
			'Use “Open in browser” above to approve access, then reload this app.',
			{
				status: 403,
				headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
			},
		)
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
