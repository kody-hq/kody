import * as Result from 'effect/Result'
/**
 * Whether a value fits an opt-in credential kind (ADR 0068). A leaf module so
 * every secret write path, including the secrets service, can check it.
 */
import { McpCallerError } from '#mcp/caller-error.ts'
import { credentialHostsAllow } from './credential-request.ts'
import { privateKeyPemToPkcs8 } from './private-key-pem.ts'

export const optInStoredCredentialKinds = ['url', 'login', 'signing'] as const

export type OptInStoredCredentialKind =
	(typeof optInStoredCredentialKinds)[number]

/**
 * Checks the value against the kind before it is stored, so a misconfigured
 * credential fails at write time instead of at first use. Messages never
 * repeat the value.
 */
export function assertOptInCredentialValue(input: {
	kind: OptInStoredCredentialKind
	value: string
	hosts: ReadonlyArray<string>
}) {
	switch (input.kind) {
		case 'url': {
			const urlResult = Result.try(() => new URL(input.value.trim()))
			if (Result.isFailure(urlResult)) {
				throw new McpCallerError('A url credential value is a whole URL.')
			}
			const url: URL = urlResult.success
			if (url.protocol !== 'https:') {
				throw new McpCallerError('A url credential value must use https://.')
			}
			if (url.username || url.password) {
				throw new McpCallerError(
					'A url credential cannot carry a username or password in its URL.',
				)
			}
			if (!credentialHostsAllow(input.hosts, url.hostname)) {
				throw new McpCallerError(
					"A url credential value's host must be one of its hosts.",
				)
			}
			return
		}
		case 'login': {
			const parsedResult = Result.try(() => JSON.parse(input.value))
			const parsed: unknown = Result.getOrElse(parsedResult, () => null)
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
				throw new McpCallerError(
					'A login credential value is a JSON object of its login fields, for example {"username":"…","password":"…"}.',
				)
			}
			return
		}
		case 'signing': {
			// HMAC material and JSON-wrapped keys are checked at signing time; a
			// bare PEM can be checked now.
			if (input.value.trimStart().startsWith('-----BEGIN ')) {
				privateKeyPemToPkcs8(input.value)
			}
			return
		}
		default: {
			const exhaustive: never = input.kind
			throw new Error(`Unhandled credential kind: ${String(exhaustive)}`)
		}
	}
}
