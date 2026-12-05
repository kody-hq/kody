export type AppShell = {
	mode: 'standard' | 'auth' | 'focused' | 'standalone'
	gutters: 'app' | 'page'
	preserveLoginReturn: boolean
}

declare module '@tanstack/router-core' {
	// oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging
	interface StaticDataRouteOption {
		shell?: Partial<AppShell>
	}
}

/** Capture the destination policy alongside root loader data so pending links
 * cannot change the shell around the still-committed page. */
export function appShellForMatches(
	matches: ReadonlyArray<{ staticData: { shell?: Partial<AppShell> } }>,
): AppShell {
	return matches.reduce<AppShell>(
		(shell, match) => ({ ...shell, ...match.staticData.shell }),
		{ mode: 'standard', gutters: 'app', preserveLoginReturn: false },
	)
}
