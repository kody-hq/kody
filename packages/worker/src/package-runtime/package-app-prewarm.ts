import { getAppBaseUrl, getPackageAppBaseUrl } from '#worker/app-base-url.ts'
import { getOrgById } from '#worker/orgs/repo.ts'
import { getServedPackageCapabilityApproval } from '#worker/package-capabilities/capability-approvals-repo.ts'
import { getPackageNameLeaf } from '#worker/package-registry/package-name.ts'
import { getSavedPackageById } from '#worker/package-registry/repo.ts'
import { loadServingPackageManifestBySourceId } from '#worker/package-registry/source.ts'
import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import { resolveHostedPackageAppLocation } from '@kody-internal/shared/public-urls.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import {
	createPackageAppPrewarmHeader,
	packageAppPrewarmHeader,
	packageAppPrewarmMountParam,
	packageAppPrewarmPath,
} from './package-app-prewarm-protocol.ts'

export async function prewarmPublishedPackageApp(input: {
	env: Env
	userId: OwnerId
	packageId: string
	sourceId: string
	commit: string
}) {
	const { env, userId, packageId, sourceId, commit } = input
	const packageAppOrigin = getPackageAppBaseUrl({ env })
	if (
		!packageAppOrigin ||
		new URL(packageAppOrigin).protocol !== 'https:' ||
		!env.COOKIE_SECRET
	)
		return
	const saved = await getSavedPackageById(env.APP_DB, { userId, packageId })
	if (!saved?.hasApp || !saved.isInternetVisible || saved.sourceId !== sourceId)
		return
	const approval = await getServedPackageCapabilityApproval(env.APP_DB, {
		packageId,
		ownerUserId: userId,
		sourceId,
	})
	if (approval?.publishedCommit !== commit) return
	const { manifest, source } = await loadServingPackageManifestBySourceId({
		env,
		baseUrl: getAppBaseUrl({ env }),
		userId,
		sourceId,
	})
	if (source.published_commit !== commit || manifest.kody.app?.prewarm !== true)
		return
	const org = await getOrgById(env.APP_DB, userId)
	if (!org) return
	const { hostedUrl, appBasePath } = resolveHostedPackageAppLocation({
		packageAppBaseUrl: packageAppOrigin,
		appBaseUrl: getAppBaseUrl({ env }),
		username: org.slug,
		kodyId: getPackageNameLeaf(saved.name),
	})
	const endpoint = new URL(packageAppPrewarmPath, hostedUrl)
	if (appBasePath)
		endpoint.searchParams.set(packageAppPrewarmMountParam, appBasePath)
	const url = endpoint.href
	const header = await createPackageAppPrewarmHeader({
		secret: env.COOKIE_SECRET,
		url,
		packageId,
		commit,
	})
	const response = await withDeadline(
		{ label: 'package_app.prewarm', timeoutMs: outboundTimeoutMs.http },
		(signal) =>
			fetch(url, {
				method: 'HEAD',
				headers: { [packageAppPrewarmHeader]: header },
				redirect: 'manual',
				signal,
			}),
	)
	if (response.status !== 204)
		throw new Error(`Package app prewarm returned ${response.status}.`)
}
