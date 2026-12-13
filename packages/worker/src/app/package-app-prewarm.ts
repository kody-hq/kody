import { parsePackageAppRequestHost } from '#worker/app-base-url.ts'
import { readPackageAppPrewarmRequest } from '#worker/package-runtime/package-app-prewarm-protocol.ts'
import {
	parsePackageAppCustomHostnamePath,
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
	const kodyId = host.kind === 'app-subdomain' ? host.kodyId : username
	const admitted = await readPackageAppAdmission({
		db: env.APP_DB,
		handle: username,
		slug: kodyId,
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
	const packagePath = parsePackageAppCustomHostnamePath({
		pathname: '/',
		username,
		kodyId,
	})
	return servePackageAppRequest({
		request: new Request(new URL('/', url), { method: 'HEAD' }),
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
