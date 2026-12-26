import type { OwnerId } from '@kody-internal/shared/owner-person-ids.ts'
import {
	outboundTimeoutMs,
	withDeadline,
} from '@kody-internal/shared/with-deadline.ts'
import type { FileMetadata } from '#universal/files.ts'
import { workspaceDirectoryMediaType } from '#universal/workspace-page.ts'
import type { EffectivePermissions } from '#worker/authorization/authorize.ts'
import { fileStoreRpc } from '#worker/files/client.ts'
import { fileTreeAccess } from '#worker/files/tree-access.ts'

export type PackageAppReadFolders = ReadonlyMap<
	string,
	{
		name?: string
		chain: ReadonlyMap<string, FileMetadata>
	}
>

export async function loadPackageAppReadFolders(
	env: Env,
	orgId: OwnerId,
	folders: ReadonlyArray<{ id: string; name?: string }>,
): Promise<PackageAppReadFolders> {
	if (!folders.length) return new Map()
	const store = fileStoreRpc(env, orgId)
	return new Map(
		await Promise.all(
			folders.map(async ({ id, name }) => {
				const ancestors = await withDeadline(
					{
						label: 'store.ancestors',
						timeoutMs: outboundTimeoutMs.durableObject,
					},
					() => store.ancestors(orgId, id),
				)
				return [
					id,
					{
						name: ancestors.length
							? ancestors
									.map((file) => file.name)
									.reverse()
									.join(' / ')
							: name,
						chain: new Map(ancestors.map((file) => [file.id, file])),
					},
				] as const
			}),
		),
	)
}

export function canReadPackageAppFolder(
	folders: PackageAppReadFolders | undefined,
	access: EffectivePermissions,
	id: string,
) {
	const chain = folders?.get(id)?.chain
	if (chain?.get(id)?.mediaType !== workspaceDirectoryMediaType) return false
	if ([...chain.values()].some((file) => file.trashedAt)) return false
	return fileTreeAccess(access, chain, 'file:read', id).allowed
}
