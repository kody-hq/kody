import type { CredentialNeed } from '#worker/credentials/credential-needs.ts'
import { readStoredPublishedCredentialNeeds } from '#worker/credentials/credential-needs-closure.ts'

export class StagedTransferCredentialNeedsUnavailable extends Error {
	constructor(sourceId: string, commit: string, cause: unknown) {
		super(
			`closure for ${sourceId}@${commit} not stored yet; restage or retry`,
			{ cause },
		)
	}
}

export async function requireStagedTransferCredentialNeeds(input: {
	env: Env
	sourceId: string
	commit: string
}): Promise<Array<CredentialNeed>>
export async function requireStagedTransferCredentialNeeds(input: {
	env: Env
	sourceId: string
	commit: string
	raw: true
}): Promise<unknown>
export async function requireStagedTransferCredentialNeeds(input: {
	env: Env
	sourceId: string
	commit: string
	raw?: true
}) {
	try {
		const result = await readStoredPublishedCredentialNeeds({
			...input,
			publishedCommit: input.commit,

			loadManifest: async () => null,
		})
		return input.raw ? result.raw : result.needs
	} catch (error) {
		throw new StagedTransferCredentialNeedsUnavailable(
			input.sourceId,
			input.commit,
			error,
		)
	}
}
