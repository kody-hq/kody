import { loadPackagePage } from '#app/package-page.ts'

/**
 * The package page behind one Files request. Routing, the file tree, and the
 * skill receipt each need it, and `loadPackagePage` keys its per-request memo
 * on every option. Load it only here so they all share one load.
 */
export function loadPackageFilesPage(input: {
	env: Env
	request: Request
	username: string
	kodyId: string
	installOrg?: string | null
}) {
	return loadPackagePage({
		env: input.env,
		request: input.request,
		username: input.username,
		kodyId: input.kodyId,
		installOrg: input.installOrg,
		includeManagementDetails: false,
		includeOpenMergeRequestCount: true,
	})
}
