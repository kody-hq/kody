import * as Effect from 'effect/Effect'
import {
	outbound,
	outboundCause,
} from '@kody-internal/shared/effect/outbound.ts'
import { jsonResponse } from '#worker/json-response.ts'
import { mediaType } from '@kody-internal/shared/media-type.ts'

/** RFC 6749 section 5.2 style error body, never cached. */
export function oauthErrorResponse(
	error: string,
	description: string,
	status = 400,
	extra: Record<string, unknown> = {},
) {
	return jsonResponse(
		{ error, error_description: description, ...extra },
		{
			status,
			headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' },
		},
	)
}

export function readFormValue(form: FormData | null, key: string) {
	const value = form?.get(key)
	return typeof value === 'string' && value.length > 0 ? value : null
}

export const readOAuthForm = Effect.fn('oauth-errors.readOAuthForm')(function* (
	request: Request,
) {
	const contentType = mediaType(request.headers.get('Content-Type'))
	if (contentType !== 'application/x-www-form-urlencoded') return null
	return yield* outbound(
		'oauth-errors.readOAuthForm.formData',
		() => request.formData(),
		{ timeout: 5000 },
	)
		.pipe(Effect.mapError(outboundCause))
		.pipe(Effect.catch(() => Effect.sync(() => (() => null)())))
})
