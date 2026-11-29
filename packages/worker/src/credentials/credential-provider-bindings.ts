/**
 * Custom secret provider (vault) bindings for the Credentials page. The
 * credentials list contract leaves them out of `credentialKinds`, so the page
 * lists them in their own section. Nothing here selects a value.
 */
import * as Effect from 'effect/Effect'
import { d1, outboundCause } from '@kody-internal/shared/effect/outbound.ts'
import type { CredentialProviderBindingItem } from '#universal/credentials-list.ts'
import { readCredentialFillPlacement } from './fill-placement.ts'

type ProviderBindingRow = {
	id: string
	provider_id: string
	provider: string | null
	package_id: string
	door_secret_name: string
	placement_json: string | null
	updated_at: string
}

export const listCredentialProviderBindings = Effect.fn(
	'credential-provider-bindings.listCredentialProviderBindings',
)(function* (
	db: D1Database,
	ownerId: string,
): Effect.fn.Return<Array<CredentialProviderBindingItem>, unknown> {
	const result = yield* d1(
		'credential-provider-bindings.listCredentialProviderBindings.all',
		() =>
			db
				.prepare(
					`SELECT id, provider_id, provider, package_id,
				coalesce((SELECT name FROM secret_entries WHERE id = door_credential_id AND deleted_at IS NULL),
					door_secret_name) AS door_secret_name,
				placement_json, updated_at
			FROM secret_provider_bindings
			WHERE user_id = ? AND id IS NOT NULL AND deleted_at IS NULL`,
				)
				.bind(ownerId)
				.all<ProviderBindingRow>(),
	).pipe(Effect.mapError(outboundCause))
	return (result.results ?? [])
		.map((row) => ({
			id: row.id,
			providerId: row.provider_id,
			provider: row.provider,
			packageId: row.package_id,
			doorSecretName: row.door_secret_name,
			placement: readCredentialFillPlacement(row.placement_json),
			updatedAt: row.updated_at,
		}))
		.sort((left, right) => left.providerId.localeCompare(right.providerId))
})
