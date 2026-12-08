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
	supplierSemanticsEnabled?: boolean
}) {
	try {
		return (
			await readStoredPublishedCredentialNeeds({
				...input,
				publishedCommit: input.commit,
				supplierSemanticsEnabled: input.supplierSemanticsEnabled ?? true,
				loadManifest: async () => null,
			})
		).needs
	} catch (error) {
		throw new StagedTransferCredentialNeedsUnavailable(
			input.sourceId,
			input.commit,
			error,
		)
	}
}
