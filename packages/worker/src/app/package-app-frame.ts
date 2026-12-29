import { html } from 'remix/html-template'
import { createHtmlResponse } from 'remix/response/html'

/** Check the method and Fetch Metadata for a same-origin iframe navigation. */
export function isPackageAppFrameRequest(request: Request) {
	return (
		request.method === 'GET' &&
		request.headers.get('Sec-Fetch-Dest') === 'iframe' &&
		request.headers.get('Sec-Fetch-Site') === 'same-origin'
	)
}

/**
 * Kody's normal CSP only allows local frames. This scriptless document narrows
 * the inner frame to the exact app host resolved by the server, including
 * verified custom domains. It never serves app markup on the Kody origin.
 */
export function packageAppFrame(
	parent: URL,
	target: URL | 'approval' | 'unavailable',
) {
	if (
		target instanceof URL &&
		(target.origin === parent.origin ||
			!(
				target.protocol === 'https:' ||
				(target.protocol === 'http:' && target.hostname.endsWith('.localhost'))
			))
	)
		target = 'unavailable'
	const app = target instanceof URL ? target : null
	const headers = {
		'Cache-Control': 'private, no-store',
		'Referrer-Policy': 'origin',
		'X-Content-Type-Options': 'nosniff',
		'X-Frame-Options': 'SAMEORIGIN',
		'X-Robots-Tag': 'noindex',
		'Permissions-Policy':
			'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
		'Content-Security-Policy': [
			"default-src 'none'",
			"base-uri 'none'",
			"form-action 'none'",
			"frame-ancestors 'self'",
			"style-src 'unsafe-inline'",
			`frame-src ${app?.origin ?? "'none'"}`,
		].join('; '),
	}
	return createHtmlResponse(
		html`<!doctype html>
			<html lang="en">
				<head>
					<title>App</title>
					<style>
						html,
						body,
						iframe {
							display: block;
							width: 100%;
							height: 100%;
							margin: 0;
							border: 0;
						}
					</style>
				</head>
				<body data-kody-launch="${target instanceof URL ? 'app' : target}">
					${
						app
							? html`<iframe
									title="App"
									src="${app.href}"
									referrerpolicy="origin"
									sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"
								></iframe>`
							: ''
					}
				</body>
			</html>`,
		{ headers },
	)
}
