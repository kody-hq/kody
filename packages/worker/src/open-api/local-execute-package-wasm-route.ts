import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import * as Effect from 'effect/Effect'
import { verifyLocalExecuteWasmGrant } from '#worker/package-runtime/local-execute-package-wasm-grant.ts'
import { loadPackageWasmDeniedSha256s } from '#worker/package-runtime/package-wasm-denylist.ts'
import {
	buildPackageWasmR2Key,
	readPackageWasmObject,
} from '#worker/package-runtime/package-wasm-modules.ts'
import { ApiError } from './errors.ts'

/** `GET` the bytes of an R2-stored Wasm module a package graph granted. */
export const localExecutePackageWasmPathPrefix =
	'/v1/local-execute/package-wasm/'

/**
 * The grant rides in its own header: execution contexts replace
 * `Authorization` with their request signature. Not `X-Kody-*`: the
 * API edge drops those as internal fleet signals.
 */
const packageWasmGrantHeader = 'Kody-Package-Wasm-Grant'

const sha256Pattern = /^[0-9a-f]{64}$/

export function isLocalExecutePackageWasmRoute(pathname: string) {
	return pathname.startsWith(localExecutePackageWasmPathPrefix)
}

export const handleLocalExecutePackageWasmRoute = Effect.fn(
	'open-api.handleLocalExecutePackageWasmRoute',
)(function* (input: {
	request: Request
	env: Env
	url: URL
}): Effect.fn.Return<Response, unknown> {
	if (input.request.method !== 'GET') {
		return yield* Effect.fail(
			new ApiError({
				status: 405,
				code: 'method_not_allowed',
				message: 'Use GET.',
				headers: { Allow: 'GET' },
			}),
		)
	}
	const sha256 = input.url.pathname.slice(
		localExecutePackageWasmPathPrefix.length,
	)
	if (
		!sha256Pattern.test(sha256) ||
		!(yield* legacy('open-api.verifyLocalExecuteWasmGrant', () =>
			verifyLocalExecuteWasmGrant({
				env: input.env,
				token: input.request.headers.get(packageWasmGrantHeader),
				sha256,
			}),
		))
	) {
		return yield* Effect.fail(
			new ApiError({
				status: 401,
				code: 'unauthorized',
				message:
					'This WebAssembly grant is not valid. Grants come from the package graph and last 24 hours; rerun the command so the CLI fetches a fresh graph.',
			}),
		)
	}
	const denied = yield* legacy('open-api.loadPackageWasmDeniedSha256s', () =>
		loadPackageWasmDeniedSha256s(input.env),
	)
	if (denied.has(sha256)) {
		return yield* Effect.fail(
			new ApiError({
				status: 404,
				code: 'not_found',
				message: `WebAssembly module ${sha256} is blocked.`,
			}),
		)
	}
	const bytes = yield* legacy('open-api.readPackageWasmObject', () =>
		readPackageWasmObject({
			env: input.env,
			key: buildPackageWasmR2Key(sha256),
			sha256,
		}),
	)
	return new Response(bytes, {
		headers: {
			'Content-Type': 'application/wasm',
			'Cache-Control': 'private, no-store',
		},
	})
})
