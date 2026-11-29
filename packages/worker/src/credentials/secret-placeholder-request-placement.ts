import * as Effect from 'effect/Effect'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
/**
 * Publish check for credential placeholders a fetch sends in a request body,
 * URL path, URL query, or whole URL. The fetch gateway fills those parts only
 * when the credential's owner allowed the part in its fill placement (ADR
 * 0068), so a package that relies on one breaks when the owner narrows the
 * placement or the rule tightens. Names come from the source; values never do.
 */
import {
	type CredentialPlacement,
	isLoginExchangeBodyPlacement,
	type PackageCredentialScan,
	scanPackageCredentials,
} from './credential-inventory-scan.ts'

/**
 * The single switch for this check. `fail` fails authoring publish; `warn`
 * appends a warning and publishes. Community installs and platform codemods
 * (`enforceCredentialStamp: false`) always only warn, so republishing existing
 * packages never breaks.
 */
export const secretPlaceholderRequestPlacementPublishMode: SecretPlaceholderRequestPlacementMode =
	'fail'

export type SecretPlaceholderRequestPlacementMode = 'warn' | 'fail'

export type SecretPlaceholderRequestPart = 'body' | 'query' | 'path' | 'url'

export type SecretPlaceholderRequestPlacementHit = {
	path: string
	line: number | null
	nameKind: 'secret' | 'integration'
	name: string
	part: SecretPlaceholderRequestPart
	/** The owner's page that allows this part, when the credential does not. */
	approvalUrl?: string
	/** A password or token in a sign-in body, which a login credential sends. */
	loginExchange?: true
}

const maxListedHits = 10

const partPhrases: Record<SecretPlaceholderRequestPart, string> = {
	body: 'the request body',
	query: 'the URL query',
	path: 'the URL path',
	url: 'the URL',
}

export function requestPartOfPlacement(
	placement: CredentialPlacement,
): SecretPlaceholderRequestPart | null {
	switch (placement.type) {
		case 'body':
		case 'query':
		case 'path':
		case 'url':
			return placement.type
		case 'other':
			return placement.context === 'url-host' ? 'url' : null
		case 'header':
		case 'header-custom':
		case 'basic':
		case 'signing':
		case 'binding':
			return null
		default: {
			const exhaustive: never = placement
			throw new Error(`Unhandled placement: ${String(exhaustive)}`)
		}
	}
}

export const findSecretPlaceholderRequestPlacements = Effect.fn(
	'secret-placeholder-request-placement.findSecretPlaceholderRequestPlacements',
)(function* (
	files: Record<string, string>,
): Effect.fn.Return<Array<SecretPlaceholderRequestPlacementHit>, unknown> {
	return secretPlaceholderRequestPlacementsOf(
		yield* legacy('scanPackageCredentials', () =>
			scanPackageCredentials({ files, slots: undefined, sites: true }),
		),
	)
})

/** The hits in a credential scan that recorded sites (`sites: true`). */
export function secretPlaceholderRequestPlacementsOf(
	scan: Pick<PackageCredentialScan, 'references'>,
): Array<SecretPlaceholderRequestPlacementHit> {
	const seen = new Set<string>()
	const hits: Array<SecretPlaceholderRequestPlacementHit> = []
	for (const reference of scan.references) {
		const part = requestPartOfPlacement(reference.placement)
		if (!part || !reference.site) continue
		const hit: SecretPlaceholderRequestPlacementHit = {
			path: reference.site.path,
			line: reference.site.line,
			nameKind: reference.nameKind,
			name: reference.name,
			part,
			...(isLoginExchangeBodyPlacement(reference.placement, reference.name)
				? { loginExchange: true as const }
				: {}),
		}
		const key = `${hit.path}:${hit.line}:${hit.nameKind}:${hit.name}:${part}`
		if (seen.has(key)) continue
		seen.add(key)
		hits.push(hit)
	}
	return hits.sort(
		(left, right) =>
			left.path.localeCompare(right.path) ||
			(left.line ?? 0) - (right.line ?? 0) ||
			left.name.localeCompare(right.name),
	)
}

function formatHit(hit: SecretPlaceholderRequestPlacementHit) {
	const where = hit.line == null ? hit.path : `${hit.path}:${hit.line}`
	const what = hit.nameKind === 'secret' ? 'secret' : 'integration token'
	const line = `- ${where}: ${what} "${hit.name}" in ${partPhrases[hit.part]}`
	return hit.approvalUrl
		? `${line}\n  Owner approval: ${hit.approvalUrl}`
		: line
}

function listHits(hits: ReadonlyArray<SecretPlaceholderRequestPlacementHit>) {
	const shown = hits.slice(0, maxListedHits)
	const extra = hits.length - shown.length
	return [
		...shown.map(formatHit),
		...(extra > 0 ? [`- and ${extra} more`] : []),
	]
}

/**
 * `hits` are the placeholders the credential does not allow (in `warn` mode,
 * every placeholder). `allowed` are the ones the credential's effective fill
 * placement already allows: they only warn, even in `fail` mode.
 */
export function formatSecretPlaceholderRequestPlacementNotice(input: {
	hits: ReadonlyArray<SecretPlaceholderRequestPlacementHit>
	allowed?: ReadonlyArray<SecretPlaceholderRequestPlacementHit>
	mode: SecretPlaceholderRequestPlacementMode
}): string | null {
	const allowed = input.allowed ?? []
	const sections: Array<string> = []
	if (input.hits.length > 0) {
		const fail = input.mode === 'fail'
		sections.push(
			[
				fail
					? "Publish failed: a fetch puts a credential placeholder in a request body, URL, or query that the credential's fill placement does not allow."
					: 'WARNING: a fetch puts a credential placeholder in a request body, URL, or query.',
				...listHits(input.hits),
				"The fetch gateway fills a credential there only when the credential's owner allowed that part in its fill placement; otherwise Kody refuses the request (credential_placement_refused) and the run fails.",
				"Fix: move the credential into a request header the API reads (for example headers: { Authorization: 'Bearer {{secret:name}}' }). A value that is not a credential, such as an account id, can be a constant in the package source instead.",
				...(input.hits.some((hit) => hit.loginExchange)
					? [
							'A password or token in a sign-in request body cannot move to a header: declare a login credential ("kind": "login" in kody.credentials), call credential(key).fetch(...) for the API, and the owner saves the login fields with a login_exchange for the sign-in request. Kody runs the sign-in on the host and adds only the session token.',
						]
					: []),
				fail
					? "If the API only reads it from that part, the credential's owner can allow the part from the owner approval link, then publish again. A whole URL can only move. This blocks publish."
					: "If the API only reads it from that part, the credential's owner can allow the part on the credential page. This does not block publish.",
			].join('\n'),
		)
	}
	if (allowed.length > 0) {
		sections.push(
			[
				"WARNING: a fetch puts a credential placeholder in a request body, URL, or query that the credential's owner allowed.",
				...listHits(allowed),
				'Hosts can log or store these parts, so a request header is safer when the API reads one. Kody fills them only while the fill placement allows the part. This does not block publish.',
			].join('\n'),
		)
	}
	return sections.length > 0 ? sections.join('\n\n') : null
}
