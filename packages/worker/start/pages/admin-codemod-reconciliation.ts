export type CodemodOutcome = {
	status: 'complete' | 'error'
	message: string
}

/** A failed step can already have saved items or changed the run ledger. */
export async function runAndRefreshCodemods(
	run: () => Promise<CodemodOutcome | undefined>,
	refresh: () => Promise<void>,
): Promise<CodemodOutcome | undefined> {
	let outcome: CodemodOutcome | undefined
	try {
		outcome = await run()
	} catch (error) {
		outcome = {
			status: 'error',
			message:
				error instanceof Error
					? error.message
					: 'Unable to complete package codemod run.',
		}
	}
	// Keep the submission gate closed until the subscribed loader reconciles.
	try {
		await refresh()
	} catch {
		if (outcome)
			return {
				status: 'error',
				message: `${outcome.message} Unable to refresh run history. Reload before retrying.`,
			}
	}
	return outcome
}
