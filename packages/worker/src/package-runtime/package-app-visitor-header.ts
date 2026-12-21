import type {
	RuntimePackageAppIdentity,
	RuntimePackageAppVisitor,
} from '@kody-internal/shared/runtime-worker.ts'

/**
 * Verified visitor identity on the request package code receives. The
 * platform sets it after authenticating the visitor's session, and only after
 * `createPackageCodeRequest` has stripped every inbound `X-Kody-*` header, so
 * a browser or upstream cannot forge it. It carries `userId`, `username`,
 * `role` (the visitor's role in the owning org, null for non-members and
 * identity-only visitors), `profile` (the agent profile acting for that person,
 * null for the person themselves), and `scopes` (default `['profile']`).
 * It grants no authority:
 * credential consumers recheck the current grant before use.
 */
export const packageAppVisitorHeaderName = 'X-Kody-Visitor'

type PackageAppVisitorHeaderValue = {
	userId: string
	username: string
	role: string | null
	profile: { id: string; name: string } | null
	scopes: ReadonlyArray<string>
}

type PackageAppVisitorHeaderInput = {
	visitor: RuntimePackageAppVisitor | null
	identity?:
		| (RuntimePackageAppIdentity & Pick<RuntimePackageAppVisitor, 'profile'>)
		| null
	scopes?: ReadonlyArray<string>
}

export function packageAppVisitorHeaderValue(
	input: PackageAppVisitorHeaderInput,
): string | null {
	const value: PackageAppVisitorHeaderValue | null = input.visitor
		? {
				userId: input.visitor.userId,
				username: input.visitor.username,
				role: input.visitor.role,
				profile: input.visitor.profile
					? { id: input.visitor.profile.id, name: input.visitor.profile.name }
					: null,
				scopes: [...(input.scopes ?? ['profile'])],
			}
		: input.identity
			? {
					userId: input.identity.userId,
					username: input.identity.username,
					role: null,
					profile: input.identity.profile
						? {
								id: input.identity.profile.id,
								name: input.identity.profile.name,
							}
						: null,
					scopes: [...(input.scopes ?? ['profile'])],
				}
			: null
	if (!value || !value.userId) return null
	// Header values must be ByteStrings; escape anything outside ASCII.
	return JSON.stringify(value).replace(
		/[\u007f-\uffff]/g,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
	)
}

/** Set (or clear) the visitor header on a request bound for package code. */
export function withPackageAppVisitorHeader(
	request: Request,
	input: PackageAppVisitorHeaderInput,
) {
	const value = packageAppVisitorHeaderValue(input)
	const next = new Request(request)
	next.headers.delete(packageAppVisitorHeaderName)
	if (value) next.headers.set(packageAppVisitorHeaderName, value)
	return next
}
