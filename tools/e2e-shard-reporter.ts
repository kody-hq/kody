import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import type {
	FullConfig,
	Reporter,
	Suite,
	TestRun,
} from '@playwright/test/reporter'

// Longest-spec-first bin packing from Validate 47533166172 (~262s per shard).
const specsByShard = [
	[
		'account-notifications.spec.ts',
		'admin-route-loading.spec.ts',
		'connect-oauth-live-replace.spec.ts',
		'connection-usage.spec.ts',
		'oauth-authorize-guest.spec.ts',
		'round-trip-budget.spec.ts',
		'start/billing-move-plan.spec.ts',
		'start/document-links.spec.ts',
		'workspace-datagrid.spec.ts',
		'workspace-document.spec.ts',
	],
	[
		'admin-rbac.spec.ts',
		'billing-success-alias.spec.ts',
		'connect-oauth-credentials.spec.ts',
		'credentials.spec.ts',
		'file-permissions.spec.ts',
		'oauth-authorize-signup.spec.ts',
		'org-switcher.spec.ts',
		'package-app-internet-visible.spec.ts',
		'passkeys.spec.ts',
		'profiles.spec.ts',
		'smoke.spec.ts',
		'workspace-overview-scroll.spec.ts',
		'workspace-sidebars.spec.ts',
	],
	[
		'account-connected-apps.spec.ts',
		'agent-picker-loading.spec.ts',
		'base-ui-controls.spec.ts',
		'credentials-deep-link.spec.ts',
		'mcp-server-mobile-layout.spec.ts',
		'org-app-personal-connect.spec.ts',
		'org-binding-guard.spec.ts',
		'public-sharing-live.spec.ts',
		'signup-verify-connect.spec.ts',
		'start/billing-checkout-link.spec.ts',
		'start/community-fork-workspace.spec.ts',
		'start/search-navigation.spec.ts',
		'start/usage-limits.spec.ts',
		'workspace-file-browser.spec.ts',
		'workspace-packages.spec.ts',
	],
	[
		'command-menu.spec.ts',
		'connect-webhook-apply-team-org.spec.ts',
		'execution-context-loading.spec.ts',
		'file-invitation-document.spec.ts',
		'html-preview.spec.ts',
		'landing-agent-marquee.spec.ts',
		'org-delete-dialog.spec.ts',
		'package-access.spec.ts',
		'package-merge-review.spec.ts',
		'route-pending-fade.spec.ts',
		'session-secret-document.spec.ts',
		'start/billing-referrals.spec.ts',
		'start/integrations-catalog.spec.ts',
		'start/session-identity.spec.ts',
		'workspace-uploads.spec.ts',
	],
	[
		'email-change-document.spec.ts',
		'file-comments.spec.ts',
		'files-hero-layout.spec.ts',
		'follows-loading.spec.ts',
		'invite-links.spec.ts',
		'json-file-viewer.spec.ts',
		'oauth-authorize-github.spec.ts',
		'package-collaborators.spec.ts',
		'public-sharing.spec.ts',
		'social-login.spec.ts',
		'start/auth-revalidation.spec.ts',
		'start/billing-success.spec.ts',
		'start/package-settings-mutations.spec.ts',
		'workspace-file-preview-retention.spec.ts',
	],
	[
		'apps-scroll-reset.spec.ts',
		'desktop-login.spec.ts',
		'error-agent-prompt-copy.spec.ts',
		'file-browser-preferences.spec.ts',
		'file-multiplayer.spec.ts',
		'file-viewers.spec.ts',
		'limited-browser-sign-in.spec.ts',
		'loading-indicator.spec.ts',
		'mcp-server-oauth-client.spec.ts',
		'repository-create.spec.ts',
		'start/org-permission-revocation.spec.ts',
		'two-factor.spec.ts',
		'ui-actor-flows.spec.ts',
		'username-suggestion.spec.ts',
		'video-comments.spec.ts',
	],
]

const assignments = new Map<string, number>()
for (const [index, files] of specsByShard.entries()) {
	for (const file of files) {
		if (assignments.has(file))
			throw new Error(`Duplicate E2E allocation: ${file}`)
		assignments.set(file, index + 1)
	}
}

export const balancedE2eShardCount = specsByShard.length

export function balancedE2eShard(file: string) {
	return (
		assignments.get(file) ??
		(createHash('sha256').update(file).digest().readUInt32BE(0) %
			balancedE2eShardCount) +
			1
	)
}

/** @public Playwright loads the reporter by config path. */
// oxlint-disable-next-line import/no-default-export -- Playwright loads reporters through their default export.
export default class E2eShardReporter implements Reporter {
	async preprocess({
		config,
		suite,
		testRun,
	}: {
		config: FullConfig
		suite: Suite
		testRun: TestRun
	}) {
		const shard = config.shard
		if (!shard || shard.total !== balancedE2eShardCount) return
		testRun.skipSharding()
		for (const test of suite.allTests()) {
			const file = relative(config.rootDir, test.location.file).replaceAll(
				'\\',
				'/',
			)
			if (balancedE2eShard(file) !== shard.current) testRun.exclude(test)
		}
	}

	printsToStdio() {
		return false
	}
}
