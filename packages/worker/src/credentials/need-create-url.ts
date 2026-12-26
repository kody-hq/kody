import { getPublishedHostedMcpPreset } from '#worker/integrations/hosted-mcp-catalog.ts'
import { findPlatformOauthSlugForProvider } from '#worker/integrations/platform-apps.ts'
import type { PackageCredentialKind } from '#worker/package-registry/types.ts'
import { buildCredentialCreateUrl } from '#universal/credential-contracts.ts'
import type { SavedCredentialNeed } from './credential-needs.ts'

const providerSlugPattern = /^[a-z0-9-]+$/

/**
 * The creation link for a need. A declared kind is locked; without one the
 * page suggests OAuth when the provider has a clear built-in default, else
 * a Key, and shows the kind chooser. Only `platform` takes the app slug.
 */
export async function buildNeedCreateUrl(input: {
	db: D1Database
	baseUrl: string
	orgSlug: string | null
	key: string
	provider: string
	need: SavedCredentialNeed | null
	packageKodyId: string | null
}) {
	const declaredKind: PackageCredentialKind | null = input.need?.kind ?? null
	const providerSlug = providerSlugPattern.test(input.provider)
		? input.provider
		: null
	const platformSlug =
		(declaredKind === null || declaredKind === 'oauth') && providerSlug
			? await findPlatformOauthSlugForProvider({
					db: input.db,
					provider: providerSlug,
				})
			: null
	// Only an explicit MCP slot can use hosted tools. A generic fetch or
	// OAuth need keeps its direct connection semantics even for the same service.
	const hosted =
		declaredKind === 'mcp' && providerSlug
			? await getPublishedHostedMcpPreset(input.db, providerSlug)
			: null
	return buildCredentialCreateUrl(input.baseUrl, {
		kind: declaredKind ?? (platformSlug ? 'oauth' : 'secret'),
		orgSlug: input.orgSlug,
		kindMode: declaredKind ? 'required' : 'hint',
		name: hosted?.name ?? input.key,
		provider: providerSlug,
		description: input.need?.description,
		packageKodyId: input.packageKodyId,
		needKey: input.need ? input.key : null,
		extra: hosted
			? { url: hosted.url, listing: String(hosted.revision) }
			: platformSlug
				? { platform: platformSlug }
				: {},
	})
}
