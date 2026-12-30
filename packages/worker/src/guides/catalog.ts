import { sortGuidesByAuthoredOrder } from './guide-order.ts'
import { parseGuideMarkdown, type Guide } from './parse-frontmatter.ts'
import {
	rewriteRelativeGuideLinks,
	type GuideSourceDir,
} from './rewrite-relative-links.ts'
import accountSecretSetup from '../../../../docs/guides/account-secret-setup.md'
import ciOidc from '../../../../docs/guides/ci-oidc.md'
import adminEvents from '../../../../docs/guides/admin-events.md'
import agentWiki from '../../../../docs/guides/agent-wiki.md'
import agentWikiBuild from '../../../../docs/guides/agent-wiki-build.md'
import agentWikiBuildingAppsCopyAndComponents from '../../../../docs/guides/agent-wiki-building-apps-copy-and-components.md'
import agentWikiBuildingAppsData from '../../../../docs/guides/agent-wiki-building-apps-data.md'
import agentWikiBuildingAppsInterface from '../../../../docs/guides/agent-wiki-building-apps-interface.md'
import agentWikiBuildingAppsJudgment from '../../../../docs/guides/agent-wiki-building-apps-judgment.md'
import agentWikiBuildingAppsReliability from '../../../../docs/guides/agent-wiki-building-apps-reliability.md'
import agentWikiBuildingAppsVisualDesign from '../../../../docs/guides/agent-wiki-building-apps-visual-design.md'
import agentWikiBuildingApps from '../../../../docs/guides/agent-wiki-building-apps.md'
import agentWikiChat from '../../../../docs/guides/agent-wiki-chat.md'
import agentWikiPackageAudit from '../../../../docs/guides/agent-wiki-package-audit.md'
import agentWikiRepository from '../../../../docs/guides/agent-wiki-repository.md'
import agentWikiSolutions from '../../../../docs/guides/agent-wiki-solutions.md'
import connectYourAgent from '../../../../docs/guides/connect-your-agent.md'
import museChat from '../../../../docs/guides/muse-chat.md'
import firstWin from '../../../../docs/guides/first-win.md'
import flakeHunter from '../../../../docs/guides/flake-hunter.md'
import sentryIssues from '../../../../docs/guides/sentry-issues.md'
import agentInbox from '../../../../docs/guides/agent-inbox.md'
import purchaseThanks from '../../../../docs/guides/purchase-thanks.md'
import howKodyWorks from '../../../../docs/guides/how-kody-works.md'
import searchAndExecute from '../../../../docs/guides/search-and-execute.md'
import googleOauth from '../../../../docs/guides/google-oauth.md'
import kodyFactory from '../../../../docs/guides/kody-factory.md'
import localMcpTunnels from '../../../../docs/guides/local-mcp-tunnels.md'
import heavyWorkOffload from '../../../../docs/guides/heavy-work-offload.md'
import publishLargePackages from '../../../../docs/guides/publish-large-packages.md'
import memory from '../../../../docs/guides/memory.md'
import agentGuidance from '../../../../docs/guides/agent-guidance.md'
import quickExample from '../../../../docs/guides/quick-example.md'
import integrationBootstrap from '../../../../docs/guides/integration-bootstrap.md'
import lockedGmailDrafts from '../../../../docs/guides/locked-gmail-drafts.md'
import lockedMcpServer from '../../../../docs/guides/locked-mcp-server.md'
import oauth from '../../../../docs/guides/oauth.md'
import openapiIntegrations from '../../../../docs/guides/openapi-integrations.md'
import packageAuthoring from '../../../../docs/guides/package-authoring.md'
import organizations from '../../../../docs/guides/organizations.md'
import chat from '../../../../docs/guides/chat.md'
import files from '../../../../docs/guides/files.md'
import packageSharing from '../../../../docs/guides/package-sharing.md'
import sharedPackages from '../../../../docs/guides/shared-packages.md'
import packageSkills from '../../../../docs/guides/package-skills.md'
import packageExportJsdoc from '../../../../docs/guides/package-export-jsdoc.md'
import packageApps from '../../../../docs/guides/package-apps.md'
import makingGreatApps from '../../../../docs/guides/making-great-apps.md'
import packageAppCustomDomains from '../../../../docs/guides/package-app-custom-domains.md'
import packageLifecycle from '../../../../docs/guides/package-lifecycle.md'
import packageVersioning from '../../../../docs/guides/package-versioning.md'
import creditsAndUsage from '../../../../docs/guides/credits-and-usage.md'
import platformEfficiency from '../../../../docs/guides/platform-efficiency.md'
import localExecute from '../../../../docs/guides/local-execute.md'
import authSetupGit from '../../../../docs/guides/auth-setup-git.md'
import openApi from '../../../../docs/guides/open-api.md'
import apiTokens from '../../../../docs/guides/api-tokens.md'
import apiVersioning from '../../../../docs/guides/api-versioning.md'
import packagesIntegrationsMcp from '../../../../docs/guides/packages-integrations-mcp.md'
import packageSubscriptions from '../../../../docs/guides/package-subscriptions.md'
import mcpEvents from '../../../../docs/guides/mcp-events.md'
import mcpTasks from '../../../../docs/guides/mcp-tasks.md'
import executionContexts from '../../../../docs/guides/execution-contexts.md'
import profiles from '../../../../docs/guides/profiles.md'
import agentApps from '../../../../docs/guides/agent-apps.md'
import mcpApps from '../../../../docs/guides/mcp-apps.md'
import wakeYourAgent from '../../../../docs/guides/wake-your-agent.md'
import textYourAgent from '../../../../docs/guides/text-your-agent.md'
import openmuse from '../../../../docs/guides/openmuse.md'
import cantOpenOrGetMail from '../../../../docs/guides/cant-open-or-get-mail.md'
import limitedBrowserSignIn from '../../../../docs/guides/limited-browser-sign-in.md'
import platformFriction from '../../../../docs/guides/platform-friction.md'
import providerDiscord from '../../../../docs/guides/providers/discord.md'
import providerDropbox from '../../../../docs/guides/providers/dropbox.md'
import providerFigma from '../../../../docs/guides/providers/figma.md'
import providerGithub from '../../../../docs/guides/providers/github.md'
import providerGoogle from '../../../../docs/guides/providers/google.md'
import providerNotion from '../../../../docs/guides/providers/notion.md'
import providerOrigin from '../../../../docs/guides/providers/origin.md'
import providerSalesforce from '../../../../docs/guides/providers/salesforce.md'
import providerSlack from '../../../../docs/guides/providers/slack.md'
import providerSpotify from '../../../../docs/guides/providers/spotify.md'
import providerZoom from '../../../../docs/guides/providers/zoom.md'
import secretBackedIntegration from '../../../../docs/guides/secret-backed-integration.md'
import secretProviders from '../../../../docs/guides/secret-providers.md'
import credentials from '../../../../docs/guides/credentials.md'
import credentialMigration from '../../../../docs/guides/credential-migration.md'
import secrets from '../../../../docs/guides/secrets.md'
import triggers from '../../../../docs/guides/triggers.md'
import whatIsKody from '../../../../docs/guides/what-is-kody.md'
import onboarding from '../../../../docs/guides/onboarding.md'
import portability from '../../../../docs/guides/portability.md'

/**
 * Source catalog for the link checker and parity tests. Keep this out of
 * Worker imports so the origin ships only the generated guide bodies shared
 * by web-catalog.ts and MCP. When adding a doc,
 * drop a `.md` file with the frontmatter contract (see
 * `parse-frontmatter.ts`) under `docs/guides/`, add one import + entry
 * here, and place it in `#universal/docs-nav.ts`. Slug = filename minus
 * `.md`.
 */
const guideSources: Array<{ slug: string; raw: string }> = [
	{ slug: 'what-is-kody', raw: whatIsKody },
	{ slug: 'search-and-execute', raw: searchAndExecute },
	{ slug: 'how-kody-works', raw: howKodyWorks },
	{ slug: 'kody-factory', raw: kodyFactory },
	{ slug: 'connect-your-agent', raw: connectYourAgent },
	{ slug: 'agent-wiki', raw: agentWiki },
	{ slug: 'agent-wiki-build', raw: agentWikiBuild },
	{
		slug: 'agent-wiki-building-apps-copy-and-components',
		raw: agentWikiBuildingAppsCopyAndComponents,
	},
	{ slug: 'agent-wiki-building-apps-data', raw: agentWikiBuildingAppsData },
	{
		slug: 'agent-wiki-building-apps-interface',
		raw: agentWikiBuildingAppsInterface,
	},
	{
		slug: 'agent-wiki-building-apps-judgment',
		raw: agentWikiBuildingAppsJudgment,
	},
	{
		slug: 'agent-wiki-building-apps-reliability',
		raw: agentWikiBuildingAppsReliability,
	},
	{
		slug: 'agent-wiki-building-apps-visual-design',
		raw: agentWikiBuildingAppsVisualDesign,
	},
	{ slug: 'agent-wiki-building-apps', raw: agentWikiBuildingApps },
	{ slug: 'agent-wiki-chat', raw: agentWikiChat },
	{ slug: 'agent-wiki-package-audit', raw: agentWikiPackageAudit },
	{ slug: 'agent-wiki-repository', raw: agentWikiRepository },
	{ slug: 'agent-wiki-solutions', raw: agentWikiSolutions },
	{ slug: 'muse-chat', raw: museChat },
	{ slug: 'onboarding', raw: onboarding },
	{ slug: 'quick-example', raw: quickExample },
	{ slug: 'portability', raw: portability },
	{ slug: 'first-win', raw: firstWin },
	{ slug: 'memory', raw: memory },
	{ slug: 'agent-guidance', raw: agentGuidance },
	{ slug: 'credentials', raw: credentials },
	{ slug: 'credential-migration', raw: credentialMigration },
	{ slug: 'secrets', raw: secrets },
	{ slug: 'secret-providers', raw: secretProviders },
	{ slug: 'packages-integrations-mcp', raw: packagesIntegrationsMcp },
	{ slug: 'organizations', raw: organizations },
	{ slug: 'chat', raw: chat },
	{ slug: 'files', raw: files },
	{ slug: 'text-your-agent', raw: textYourAgent },
	{ slug: 'openmuse', raw: openmuse },
	{ slug: 'triggers', raw: triggers },
	{ slug: 'credits-and-usage', raw: creditsAndUsage },
	{ slug: 'platform-efficiency', raw: platformEfficiency },
	{ slug: 'local-execute', raw: localExecute },
	{ slug: 'auth-setup-git', raw: authSetupGit },
	{ slug: 'open-api', raw: openApi },
	{ slug: 'api-tokens', raw: apiTokens },
	{ slug: 'api-versioning', raw: apiVersioning },
	{ slug: 'flake-hunter', raw: flakeHunter },
	{ slug: 'sentry-issues', raw: sentryIssues },
	{ slug: 'agent-inbox', raw: agentInbox },
	{ slug: 'purchase-thanks', raw: purchaseThanks },
	{ slug: 'package-lifecycle', raw: packageLifecycle },
	{ slug: 'package-versioning', raw: packageVersioning },
	{ slug: 'package-authoring', raw: packageAuthoring },
	{ slug: 'package-sharing', raw: packageSharing },
	{ slug: 'shared-packages', raw: sharedPackages },
	{ slug: 'package-skills', raw: packageSkills },
	{ slug: 'package-export-jsdoc', raw: packageExportJsdoc },
	{ slug: 'making-great-apps', raw: makingGreatApps },
	{ slug: 'package-apps', raw: packageApps },
	{ slug: 'package-app-custom-domains', raw: packageAppCustomDomains },
	{ slug: 'package-subscriptions', raw: packageSubscriptions },
	{ slug: 'mcp-events', raw: mcpEvents },
	{ slug: 'mcp-tasks', raw: mcpTasks },
	{ slug: 'execution-contexts', raw: executionContexts },
	{ slug: 'profiles', raw: profiles },
	{ slug: 'ci-oidc', raw: ciOidc },
	{ slug: 'agent-apps', raw: agentApps },
	{ slug: 'mcp-apps', raw: mcpApps },
	{ slug: 'wake-your-agent', raw: wakeYourAgent },
	{ slug: 'heavy-work-offload', raw: heavyWorkOffload },
	{ slug: 'publish-large-packages', raw: publishLargePackages },
	{ slug: 'integration-bootstrap', raw: integrationBootstrap },
	{ slug: 'oauth', raw: oauth },
	{ slug: 'google-oauth', raw: googleOauth },
	{ slug: 'secret-backed-integration', raw: secretBackedIntegration },
	{ slug: 'account-secret-setup', raw: accountSecretSetup },
	{ slug: 'openapi-integrations', raw: openapiIntegrations },
	{ slug: 'local-mcp-tunnels', raw: localMcpTunnels },
	{ slug: 'locked-mcp-server', raw: lockedMcpServer },
	{ slug: 'locked-gmail-drafts', raw: lockedGmailDrafts },
	{ slug: 'discord', raw: providerDiscord },
	{ slug: 'dropbox', raw: providerDropbox },
	{ slug: 'figma', raw: providerFigma },
	{ slug: 'github', raw: providerGithub },
	{ slug: 'google', raw: providerGoogle },
	{ slug: 'notion', raw: providerNotion },
	{ slug: 'origin', raw: providerOrigin },
	{ slug: 'salesforce', raw: providerSalesforce },
	{ slug: 'slack', raw: providerSlack },
	{ slug: 'spotify', raw: providerSpotify },
	{ slug: 'zoom', raw: providerZoom },
	{ slug: 'limited-browser-sign-in', raw: limitedBrowserSignIn },
	{ slug: 'cant-open-or-get-mail', raw: cantOpenOrGetMail },
	{ slug: 'platform-friction', raw: platformFriction },
	{ slug: 'admin-events', raw: adminEvents },
]

function buildCatalog(): ReadonlyArray<Guide> {
	const parsed = guideSources.map(({ slug, raw }) =>
		parseGuideMarkdown(slug, raw),
	)
	const ids = new Set<string>()
	for (const guide of parsed) {
		if (ids.has(guide.id)) {
			throw new Error(`Duplicate guide id "${guide.id}".`)
		}
		ids.add(guide.id)
	}
	// Authored bodies keep GitHub-relative links; the bundled copies rewrite
	// them so every serving surface gets resolvable targets.
	const knownSlugs = new Set(parsed.map((guide) => guide.slug))
	const rewritten = parsed.map((guide) => {
		const sourceDir: GuideSourceDir =
			guide.category === 'provider' ? 'docs/guides/providers' : 'docs/guides'
		return {
			...guide,
			body: rewriteRelativeGuideLinks({
				body: guide.body,
				sourceDir,
				knownSlugs,
			}),
		}
	})
	// `guideSources` above is already written in reading order, but sorting
	// through the shared `guide-order.ts` helper (rather than relying on that
	// literal array order) makes the order an explicit, enforced invariant
	// shared with the generated catalog modules — see guide-order.ts.
	return sortGuidesByAuthoredOrder(rewritten)
}

export const guides: ReadonlyArray<Guide> = buildCatalog()

const guidesBySlug = new Map(guides.map((guide) => [guide.slug, guide]))
const guidesById = new Map(guides.map((guide) => [guide.id, guide]))

export function getGuideBySlug(slug: string): Guide | null {
	return guidesBySlug.get(slug) ?? null
}

export function getGuideById(id: string): Guide | null {
	return guidesById.get(id) ?? null
}
