import * as Sentry from '@sentry/cloudflare'
import { isNotFound, isRedirect } from '@tanstack/react-router'
import { getErrorCauseChain } from '@kody-internal/shared/error-message.ts'
import { wasSentryReported } from '../../src/app/sentry-reported-error.ts'
import { html } from 'remix/html-template'
import {
	classifyRetryableD1Error,
	readD1RetryAttempts,
} from '@kody-internal/shared/d1-retry.ts'
import { packageAppOauthPaths } from '#universal/package-app-oauth-paths.ts'
import { internalErrorPageImageSrc } from '#universal/internal-error-page.ts'
import { d1UnavailableRetryAfterSeconds } from '../../src/app/document-error-log.ts'
import { render } from '../../src/app/render.ts'

function retryHref(request: Request, form?: FormData) {
	const params =
		request.method === 'POST'
			? new URLSearchParams()
			: new URL(request.url).searchParams
	if (form) {
		// Resume only the original authorization, never the decision or picks.
		for (const name of [
			'client_id',
			'redirect_uri',
			'response_type',
			'code_challenge',
			'code_challenge_method',
			'scope',
			'state',
			'device_user_code',
		]) {
			const value = form.get(name)
			if (typeof value === 'string') params.set(name, value)
		}
	}
	params.set('prompt', 'consent')
	return `${packageAppOauthPaths.authorize}?${params}`
}

// Error messages and custom fields can contain the full authorization URL.
// Keep source locations from the original worker stacks, including wrapped reads.
function reportFailure(error: unknown, method: string, cause: string | null) {
	const frames = getErrorCauseChain(error)
		.flatMap((entry) => {
			if (!(entry instanceof Error) || !entry.stack) return []
			return entry.stack
				.split('\n')
				.slice(entry.message.split('\n').length)
				.filter((line) => /^\s+at [^?&#=\n]+:\d+:\d+\)?$/.test(line))
		})
		.slice(0, 24)
	const diagnostic = new Error('Package app authorization failed')
	if (error instanceof TypeError) diagnostic.name = 'TypeError'
	if (error instanceof RangeError) diagnostic.name = 'RangeError'
	if (error instanceof SyntaxError) diagnostic.name = 'SyntaxError'
	diagnostic.stack = [diagnostic.toString(), ...frames].join('\n')
	console.error(diagnostic.message, {
		method,
		cause: cause ?? 'unexpected',
		attempts: readD1RetryAttempts(error),
		stack: diagnostic.stack,
	})
	if (cause || wasSentryReported(error)) return
	try {
		Sentry.withScope((scope) => {
			// The SDK can attach the current request independently of the error.
			scope.addEventProcessor((event) => {
				delete event.request
				delete event.breadcrumbs
				return event
			})
			Sentry.captureException(diagnostic, {
				tags: { surface: 'package-app-oauth-authorize', method },
			})
		})
	} catch {
		// Reporting must not prevent the fallback document from rendering.
	}
}

export function packageAppOauthError(
	request: Request,
	error: unknown,
	form?: FormData,
) {
	if (error instanceof Response || isRedirect(error) || isNotFound(error))
		throw error
	const cause = classifyRetryableD1Error(error)
	reportFailure(error, request.method, cause)
	const headers = new Headers({ 'Cache-Control': 'private, no-store' })
	if (cause) headers.set('Retry-After', String(d1UnavailableRetryAfterSeconds))
	const response = render(
		html`<!doctype html>
			<html lang="en">
				<head>
					<meta charset="utf-8" />
					<meta name="viewport" content="width=device-width, initial-scale=1" />
					<title>Sign-in interrupted | Kody</title>
					<style>
						body {
							margin: 0;
							background: #fafafa;
							color: #18181b;
							font:
								1rem/1.5 system-ui,
								sans-serif;
						}
						main {
							margin: auto;
							max-width: 26rem;
							padding: 8vh 1.5rem;
							text-align: center;
						}
						img {
							width: min(12rem, 45vw);
							height: auto;
						}
						h1 {
							font-size: 1.75rem;
							line-height: 1.2;
							margin: 1rem 0;
						}
						a {
							display: inline-block;
							background: #18181b;
							color: white;
							border-radius: 0.6rem;
							padding: 0.75rem 1.5rem;
							font-weight: 600;
							text-decoration: none;
							margin-top: 0.5rem;
						}
						a:hover {
							text-decoration: underline;
						}
						@media (prefers-color-scheme: dark) {
							body {
								background: #18181b;
								color: #fafafa;
							}
							a {
								background: #fafafa;
								color: #18181b;
							}
						}
					</style>
				</head>
				<body>
					<main>
						<img
							src="${internalErrorPageImageSrc}"
							width="1024"
							height="1536"
							alt=""
						/>
						<h1>Sign-in interrupted</h1>
						<p>
							${cause ? 'Kody is temporarily unavailable. Wait a few seconds, then try signing in again.' : 'Kody couldn’t finish signing you in. Please try again.'}
						</p>
						<a href="${retryHref(request, form)}">Try again</a>
					</main>
				</body>
			</html>`,
		{ status: cause ? 503 : 500, headers },
	)
	response.headers.set('Referrer-Policy', 'no-referrer')
	return request.method === 'HEAD' ? new Response(null, response) : response
}
