import '@tanstack/router-core'

type KodyStartRequestContext = {
	nonce: string
	/** Server-only bindings, including provider helpers added for this request. */
	env?: unknown
	documentFailure?: { status: 403 | 404 | 500 }
	accountSwitchEvent?: string
}

declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface Register {
		server: { requestContext: KodyStartRequestContext }
	}
}
