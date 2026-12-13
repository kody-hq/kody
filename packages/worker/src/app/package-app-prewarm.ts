import { parsePackageAppRequestHost } from '#worker/app-base-url.ts'
import { buildPackageAppSubdomainPath } from '@kody-internal/shared/public-urls.ts'
import {
	packageAppPrewarmMountParam,
	readPackageAppPrewarmRequest,
} from '#worker/package-runtime/package-app-prewarm-protocol.ts'
import {
	parsePackageAppCustomHostnamePath,
	parsePackageAppSubdomainPath,
	servePackageAppRequest,
} from '#worker/package-runtime/package-app-serve.ts'
import { readPackageAppAdmission } from './package-app-admission.ts'

export async function handlePackageAppPrewarm(request: Request, env: Env) {
	const notFound = () =>
		new Response(null, {
			status: 404,
			headers: { 'Cache-Control': 'no-store' },
		})
	const url = new URL(request.url)
	const host = parsePackageAppRequestHost({ env, url })
	if (
		host?.role !== 'canonical' ||
		(host.kind !== 'app-subdomain' && host.kind !== 'user-subdomain')
	)
		return notFound()
	const target = await readPackageAppPrewarmRequest(env, request)
	if (!target) return notFound()
	const { username } = host
	const mount = url.searchParams.get(packageAppPrewarmMountParam)
	const packagePath =
		mount === null
			? parsePackageAppCustomHostnamePath({
					pathname: '/',
					username,
					kodyId: host.kind === 'app-subdomain' ? host.kodyId : username,
				})
			: host.kind === 'user-subdomain'
				? parsePackageAppSubdomainPath({ pathname: mount, username })
				: null
	if (
		!packagePath ||
		(mount !== null &&
			mount !== buildPackageAppSubdomainPath({ kodyId: packagePath.kodyId }))
	)
		return notFound()
	const admitted = await readPackageAppAdmission({
		db: env.APP_DB,
		handle: username,
		slug: packagePath.kodyId,
	})
	const saved = admitted?.lookup?.savedPackage
	if (
		!admitted ||
		!saved ||
		admitted.lookup?.retired ||
		saved.id !== target.packageId ||
		saved.userId !== admitted.org.userId ||
		admitted.approvedCommit !== target.commit ||
		admitted.source?.serving_commit !== target.commit
	)
		return notFound()
	return servePackageAppRequest({
		request: new Request(new URL(mount ?? '/', url), { method: 'HEAD' }),
		env,
		owner: { ...admitted.org, email: '' },
		visitor: null,
		approvedPublishedCommit: target.commit,
		resolvedSlug: admitted.lookup ?? undefined,
		resolvedManifestSource: admitted.source,
		prewarmCommit: target.commit,
		packagePath,
	})
}
