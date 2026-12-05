import {
	getPackageAppBaseUrl,
	type PackageAppOriginEnv,
} from '#worker/app-base-url.ts'

const hstsHeader = 'Strict-Transport-Security'
const hstsValue = 'max-age=604800'

function isLocalHostname(hostname: string) {
	return (
		hostname === 'localhost' ||
		hostname.endsWith('.localhost') ||
		hostname === '127.0.0.1' ||
		hostname === '[::1]'
	)
}

function excludesCertificateValidation(pathname: string) {
	return (
		pathname.startsWith('/.well-known/acme-challenge/') ||
		pathname.startsWith('/.well-known/pki-validation/')
	)
}

function setPackageHostHsts(response: Response) {
	if (response.headers.get(hstsHeader) === hstsValue) return response
	const webSocket = response.webSocket
	if (response.status === 101 && !webSocket) return response

	const headers = new Headers(response.headers)
	headers.set(hstsHeader, hstsValue)
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
		...(webSocket ? { webSocket } : {}),
	})
}

export async function withPackageHostHttps(input: {
	request: Request
	env: PackageAppOriginEnv
	isVerifiedCustomHostname: () => Promise<boolean>
	serve: () => Promise<Response>
	run?: (serve: () => Promise<Response>) => Promise<Response>
}) {
	const { request, env, serve, isVerifiedCustomHostname, run } = input
	let enforceHsts = false
	const handle = async () => {
		const base = getPackageAppBaseUrl({ env })
		if (!base?.startsWith('https://')) return serve()
		const baseUrl = new URL(base)

		const url = new URL(request.url)
		const hostname = url.hostname.toLowerCase().replace(/\.+$/, '')
		if (
			isLocalHostname(hostname) ||
			hostname === 'workers.dev' ||
			hostname.endsWith('.workers.dev')
		) {
			return serve()
		}
		const isHttp = url.protocol === 'http:'
		if (
			isHttp
				? excludesCertificateValidation(url.pathname)
				: url.protocol !== 'https:'
		) {
			return serve()
		}

		const apex = baseUrl.hostname.toLowerCase().replace(/\.+$/, '')
		if (
			hostname !== apex &&
			!hostname.endsWith(`.${apex}`) &&
			!(await isVerifiedCustomHostname())
		) {
			return serve()
		}

		if (isHttp) {
			url.protocol = 'https:'
			return Response.redirect(url.href, 301)
		}
		enforceHsts = true
		return serve()
	}
	const response = await (run ? run(handle) : handle())
	return enforceHsts ? setPackageHostHsts(response) : response
}
