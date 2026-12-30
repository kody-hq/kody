import { acquisitionPageSummaries } from '#universal/acquisition/metadata.ts'
import { isAccountConnectionAgent } from '#universal/account-connections.ts'
import type { AppLoaderData } from '#universal/loader-data.ts'
import { onboardingAgentLabel } from '#universal/onboarding-mcp-clients.ts'
import {
	type PackageCredentialsTab,
	packageCredentialsTabLabel,
} from '#universal/package-credentials-page.ts'
import { docHref, docsIntroSlug } from '#universal/docs-nav.ts'
import { BLOG_AUTHOR_NAME } from '#universal/blog-display.ts'
import { getBlogCategory } from '#universal/blog-taxonomy.ts'
import {
	homeOgImagePath,
	readHomeOgVariant,
	applyHomeOgVariant,
} from '#universal/home-og-variants.ts'
import {
	findForAudience,
	forAudienceHref,
	forAudienceDescription,
} from '#universal/for-audiences.ts'
import { publicOgPages, type PublicOgPageId } from '#universal/og-pages.ts'
import {
	findWithAgentByPathname,
	withAgentHref,
} from '#universal/with-agents.ts'

export const DEFAULT_DOCUMENT_TITLE = 'Kody'
export const NOT_FOUND_DOCUMENT_TITLE = 'Not found'

const INTERNAL_ERROR_DOCUMENT_TITLE = 'Something went wrong'

type DocumentHeadLink = {
	rel: string
	hrefPath: string
	type?: string
	title?: string
	/** Keep href origin-relative for same-origin assets (e.g. stylesheets under CSP). */
	sameOrigin?: boolean
}

type DocumentHeadOg = {
	title: string
	description: string
	imagePath: string
}

/**
 * Route-relative head descriptor. Paths stay origin-relative so the same
 * registry works for SSR (absolute URLs) and SPA updates (`location.origin`).
 */
/** Open Graph `article:*` fields; their presence sets `og:type` to article. */
type DocumentHeadArticle = {
	publishedTime: string
	modifiedTime?: string
	section: string
	author: string
}

export type DocumentHeadDescriptor = {
	title: string
	description?: string
	canonicalPath?: string
	og?: DocumentHeadOg
	article?: DocumentHeadArticle
	links?: Array<DocumentHeadLink>
}

export type ResolvedDocumentHead = {
	title: string
	description?: string
	canonicalUrl?: string
	og?: {
		title: string
		description: string
		imageUrl: string
	}
	article?: DocumentHeadArticle
	links?: Array<{
		rel: string
		href: string
		type?: string
		title?: string
	}>
}

type DocumentHeadContext = {
	pathname: string
	search: string
	params: Record<string, string | undefined>
	loaderData?: Partial<AppLoaderData>
}

type DocumentHeadResolver =
	| DocumentHeadDescriptor
	| ((context: DocumentHeadContext) => DocumentHeadDescriptor)

function truncateText(text: string, maxLength: number) {
	const trimmed = text.trim()
	if (trimmed.length <= maxLength) return trimmed
	return `${trimmed.slice(0, maxLength - 1)}…`
}

function titleOnly(title: string): DocumentHeadDescriptor {
	return { title }
}

export function fileDocumentHead(
	name: string | undefined,
	fallback: 'Files' | 'Shared file' | 'Link unavailable',
): ResolvedDocumentHead {
	const title = name?.trim()
	return { title: title ? `${title} | Kody` : fallback }
}

function packageCredentialsHead(
	tab: PackageCredentialsTab,
): DocumentHeadResolver {
	return ({ loaderData, pathname }) => {
		const page = loaderData?.packageCredentials
		const label = packageCredentialsTabLabel(tab)
		if (page && !page.ok) return titleOnly(NOT_FOUND_DOCUMENT_TITLE)
		if (!page) return titleOnly(`Package ${label.toLowerCase()}`)
		return {
			title: `${page.shell.name} ${label.toLowerCase()}`,
			canonicalPath: pathname,
		}
	}
}

/**
 * Shared by the canonical `/@owner/kody-id` URL and the listing-uuid URL that
 * redirects to it, so a listing describes itself identically either way.
 */
function communityListingHead({
	loaderData,
	pathname,
}: DocumentHeadContext): DocumentHeadDescriptor {
	const shell = loaderData?.communityDetailShell
	if (!shell?.ok) {
		if (shell && 'notFound' in shell) {
			return titleOnly(NOT_FOUND_DOCUMENT_TITLE)
		}
		return titleOnly('Package')
	}
	const title = shell.listingId
		? `${shell.name} | Kody public package`
		: shell.name
	if (!shell.listingId) {
		return {
			title,
			canonicalPath: pathname,
		}
	}
	return {
		title,
		canonicalPath: pathname,
		og: {
			title,
			description: truncateText(shell.description, 200),
			imagePath: `/community/${shell.listingId}/og.png`,
		},
	}
}

/**
 * `/?og=<key>` shares a variant card. The canonical URL stays `/` so the
 * unfurl target does not keep the query. Unknown keys keep the default home
 * card. The browser strips `og` after load; crawlers only see this HTML.
 */
function homeDocumentHead(
	context: DocumentHeadContext,
): DocumentHeadDescriptor {
	const head = publicPageHead('home', publicOgPages.home.ogTitle)
	const variant = readHomeOgVariant(context.search)
	if (!variant || !head.og) return head
	const page = applyHomeOgVariant(publicOgPages.home, variant)
	return {
		...head,
		og: {
			title: page.ogTitle,
			description: page.ogDescription,
			imagePath: homeOgImagePath(variant.id),
		},
	}
}

function markdownAlternate(path: string) {
	return {
		rel: 'alternate',
		type: 'text/markdown',
		hrefPath: path + '.md',
	} as const
}

function publicPageHead(
	pageId: PublicOgPageId,
	title: string,
	extra?: Pick<DocumentHeadDescriptor, 'links'> & { imagePath?: string },
): DocumentHeadDescriptor {
	const page = publicOgPages[pageId]
	return {
		title,
		canonicalPath: page.path,
		og: {
			title: page.ogTitle,
			description: page.ogDescription,
			imagePath: extra?.imagePath ?? `/og/${pageId}.png`,
		},
		links: extra?.links,
	}
}

/**
 * Feature pages share `feature-pages.css`. A detail page also loads its own
 * animated scenes (`/feature-scenes/<feature>.css`), so no page pays for the
 * other pages' scene styles.
 */
function featurePageHead(
	pageId: PublicOgPageId,
	title: string,
	scenes: string | ReadonlyArray<string> = [],
): DocumentHeadDescriptor {
	const sceneSheets = typeof scenes === 'string' ? [scenes] : scenes
	return {
		...publicPageHead(pageId, title, {
			links: [
				{
					rel: 'stylesheet',
					hrefPath: '/feature-pages.css',
					sameOrigin: true,
				},
				...sceneSheets.map((scene) => ({
					rel: 'stylesheet',
					hrefPath: `/feature-scenes/${scene}.css`,
					sameOrigin: true,
				})),
			],
		}),
		description: publicOgPages[pageId].ogDescription,
	}
}

/**
 * `/docs` and `/docs/:slug` share one head: the introduction is canonical at
 * `/docs` itself, every other doc at its own `/docs/:slug`.
 */
function docDetailHead({
	loaderData,
}: DocumentHeadContext): DocumentHeadDescriptor {
	const doc = loaderData?.docDetail
	if (!doc?.ok) {
		return titleOnly('Docs')
	}
	const title =
		doc.slug === docsIntroSlug ? 'Kody Docs' : `${doc.title} | Kody Docs`
	return {
		title,
		description: doc.summary,
		canonicalPath: docHref(doc.slug),
		...(doc.ogImage
			? {
					og: {
						title,
						description: doc.summary,
						imagePath: `/docs/${encodeURIComponent(doc.slug).replaceAll('.', '%2E')}/og.png`,
					},
				}
			: {}),
	}
}

/**
 * Single registry for document head metadata (title, OG/Twitter, canonical,
 * alternate links). SSR and the client router both resolve from here so SPA
 * navigations keep `<head>` in sync without per-route wiring.
 */
const routeDocumentHeads = {
	home: homeDocumentHead,
	account: titleOnly('Account settings'),
	accountSecurity: titleOnly('Security'),
	accountData: titleOnly('Data & deletion'),
	accountChat: titleOnly('Chats'),
	accountOrganizations: titleOnly('Organizations'),
	orgBilling: titleOnly('Billing'),
	orgBillingCheckout: titleOnly('Check out Pro'),
	orgBillingMovePlan: titleOnly('Move your plan'),
	orgBillingSuccess: titleOnly("You're in"),
	orgUsage: titleOnly('Usage'),
	orgCredits: titleOnly('Credits'),
	accountUsage: titleOnly('Usage'),
	accountExperiments: titleOnly('Experiments'),
	accountConnectedApps: titleOnly('Connected apps'),
	communityPackageApproveCredentials: titleOnly('Approve credential mappings'),
	orgApprovalBundle: titleOnly('Review approvals'),
	communityPackageApprovePublish: titleOnly('Approve package publish'),
	communityPackageApproveCapabilities: titleOnly(
		'Approve internet-visible capabilities',
	),
	accountPackageFiles: ({ loaderData }) => {
		const files = loaderData?.packageFiles
		return titleOnly(files?.ok ? `${files.title} files` : 'Package files')
	},
	accountPasskeys: titleOnly('Passkeys'),
	accountMcpOauthClients: titleOnly('MCP OAuth clients'),
	accountTwoFactor: titleOnly('Two-factor authentication'),
	admin: titleOnly('Admin users'),
	adminOrgs: titleOnly('Admin organizations'),
	adminOrgDetail: titleOnly('Admin organization'),
	adminUsers: titleOnly('Admin users'),
	adminUserDetail: titleOnly('Admin users'),
	adminAccountDeletion: titleOnly('Delete account'),
	adminReservedUsernames: titleOnly('Admin reserved usernames'),
	adminStarterTemplates: titleOnly('Starter templates'),
	adminStarterTemplateNew: titleOnly('Starter templates'),
	adminStarterTemplateDetail: titleOnly('Starter templates'),
	adminFeatureFlags: titleOnly('Admin feature flags'),
	adminPlatformIntegrations: titleOnly('Admin platform integrations'),
	adminPlatformIntegrationNew: titleOnly('Admin platform integrations'),
	adminPlatformIntegrationDetail: titleOnly('Admin platform integrations'),
	adminProviderMarks: titleOnly('Admin provider marks'),
	adminCodemods: titleOnly('Admin codemods'),
	adminRoles: titleOnly('Admin roles'),
	adminCommunityReports: titleOnly('Community reports'),
	adminSessionInsights: titleOnly('Admin session insights'),
	adminClientVersions: titleOnly('Admin client version age'),
	adminPlatformFeedback: titleOnly('Admin platform feedback'),
	adminSystemEmail: titleOnly('Admin system email'),
	blog: publicPageHead('blog', 'Blog', {
		links: [
			{
				rel: 'alternate',
				type: 'application/rss+xml',
				title: 'Kody Blog RSS',
				hrefPath: '/blog/rss.xml',
			},
		],
	}),
	blogPost: ({ loaderData, pathname }) => {
		const post = loaderData?.blogPost
		if (!post?.ok) {
			return titleOnly('Blog')
		}
		const title = `${post.title} | Kody Blog`
		return {
			title,
			canonicalPath: pathname,
			og: {
				title,
				description: post.description,
				imagePath: `/blog/${post.slug}/og.png`,
			},
			article: {
				publishedTime: post.date,
				...(post.updated ? { modifiedTime: post.updated } : {}),
				section: getBlogCategory(post.category)?.label ?? post.category,
				author: BLOG_AUTHOR_NAME,
			},
		}
	},
	blogCategory: ({ loaderData, pathname }) => {
		const category = loaderData?.blogCategory
		if (!category?.ok) return titleOnly('Blog')
		const title = `${category.label} | Kody Blog`
		return {
			title,
			canonicalPath: pathname,
			og: {
				title,
				description: category.description,
				imagePath: '/og/blog.png',
			},
			links: [
				{
					rel: 'alternate',
					type: 'application/rss+xml',
					title: `Kody Blog RSS: ${category.label}`,
					hrefPath: `${pathname}/rss.xml`,
				},
			],
		}
	},
	blogSeries: ({ loaderData, pathname }) => {
		const series = loaderData?.blogSeries
		if (!series?.ok) return titleOnly('Blog')
		const title = `${series.title} | Kody Blog`
		return {
			title,
			canonicalPath: pathname,
			og: {
				title,
				description: series.description,
				imagePath: '/og/blog.png',
			},
		}
	},
	docs: docDetailHead,
	docsConnect: ({ pathname }) => ({
		title: 'Connect a provider | Kody Docs',
		description:
			'Connect an account through a built-in app, review permissions or set up your own credentials in Kody.',
		canonicalPath: pathname,
	}),
	docDetail: docDetailHead,
	community: publicPageHead('community', 'Public packages'),
	communityDetail: communityListingHead,
	communityPackage: communityListingHead,
	communityPackageSettings: ({ loaderData, pathname }) => {
		const shell = loaderData?.communityDetailShell
		if (!shell?.ok) {
			if (shell && 'notFound' in shell) {
				return titleOnly(NOT_FOUND_DOCUMENT_TITLE)
			}
			return titleOnly('Package settings')
		}
		return {
			title: `${shell.name} settings`,
			canonicalPath: pathname,
		}
	},
	communityPackageCredentials: packageCredentialsHead('credentials'),
	communityPackageMappings: packageCredentialsHead('mappings'),
	communityPackageTriggers: packageCredentialsHead('triggers'),
	communityPackageCollaborators: ({ loaderData, pathname }) => {
		const page = loaderData?.packageCollaborators
		if (page && !page.ok) return titleOnly(NOT_FOUND_DOCUMENT_TITLE)
		if (!page) return titleOnly('Package collaborators')
		return {
			title: `${page.shell.name} collaborators`,
			canonicalPath: pathname,
		}
	},
	communityPackageConnectedPeople: ({ loaderData, pathname }) => {
		const page = loaderData?.packageAppConnectedPeople
		if (page && !page.ok) return titleOnly(NOT_FOUND_DOCUMENT_TITLE)
		if (!page) return titleOnly('Connected people')
		return {
			title: `${page.shell.name} connected people`,
			canonicalPath: pathname,
		}
	},
	communityPackageForks: ({ loaderData, pathname }) => {
		const page = loaderData?.packageForks
		if (!page) return titleOnly('Package forks')
		return {
			title: `${page.shell.name} forks`,
			canonicalPath: pathname,
		}
	},
	communityDetailFiles: ({ loaderData, pathname }) => {
		const files = loaderData?.packageFiles
		if (!files?.ok) return titleOnly('Package files')
		return {
			title: `${files.title} files`,
			canonicalPath: pathname,
		}
	},
	communityPackageFiles: ({ loaderData, pathname }) => {
		const files = loaderData?.packageFiles
		if (!files?.ok) return titleOnly('Package files')
		return {
			title: `${files.title} files`,
			canonicalPath: pathname,
		}
	},
	communityPackageTree: ({ loaderData, pathname }) => {
		const files = loaderData?.packageFiles
		if (!files?.ok) return titleOnly('Package files')
		return {
			title: `${files.title} files`,
			canonicalPath: pathname,
		}
	},
	profile: ({ loaderData, params, pathname }) => {
		const shell = loaderData?.profileShell
		if (shell && !shell.ok) {
			return titleOnly('Profile unavailable')
		}
		if (!shell?.ok) {
			const username = params.username
			return titleOnly(username ? `@${username}` : 'Profile')
		}

		const title = shell.displayName
		if (shell.visibility !== 'public') {
			return titleOnly(title)
		}

		const ogTitle = `${shell.displayName} (@${shell.username}) | Kody`
		const isOrg = shell.ownerKind === 'org'
		const ogDescription =
			shell.bio == null || shell.bio.trim() === ''
				? isOrg
					? 'Organization on Kody.'
					: 'Community profile on Kody.'
				: truncateText(shell.bio, 200)
		return {
			title,
			canonicalPath: pathname,
			og: {
				title: ogTitle,
				description: ogDescription,
				// The profile card renders people only; org pages use the site card.
				imagePath: isOrg
					? '/og/home.png'
					: `/profiles/${shell.username}/og.png`,
			},
		}
	},
	notFoundPage: titleOnly(NOT_FOUND_DOCUMENT_TITLE),
	internalErrorPage: titleOnly(INTERNAL_ERROR_DOCUMENT_TITLE),
	login: publicPageHead('login', 'Sign in'),
	signup: publicPageHead('signup', 'Sign up'),
	onboarding: publicPageHead('onboarding', 'Get started'),
	onboardingStep1: publicPageHead('onboarding', 'Get started'),
	onboardingStep1Agent: publicPageHead('onboarding', 'Get started'),
	onboardingStep2: publicPageHead('onboarding', 'Get started'),
	onboardingStep2Service: publicPageHead('onboarding', 'Get started'),
	onboardingStep3: publicPageHead('onboarding', 'Get started'),
	onboardingStep3Agent: publicPageHead('onboarding', 'Get started'),
	pendingVerification: titleOnly('Verify your email'),
	features: featurePageHead(
		'features',
		'Kody features for your AI agents | Kody',
	),
	featureMemory: featurePageHead(
		'feature-memory',
		'Shared memory for your AI agents | Kody',
		'memory',
	),
	featurePackages: featurePageHead(
		'feature-packages',
		'Reusable packages for your AI agents | Kody',
		'packages',
	),
	featureTriggers: featurePageHead(
		'feature-triggers',
		'Triggers and automation for your AI agents | Kody',
		'triggers',
	),
	featureCredentials: featurePageHead(
		'feature-credentials',
		'Credentials for your AI agents | Kody',
		['secrets', 'integrations'],
	),
	featureApps: featurePageHead(
		'feature-apps',
		'Package apps for your AI agents | Kody',
		'apps',
	),
	featureSkills: featurePageHead(
		'feature-skills',
		'Agent Skills for your AI agents | Kody',
	),
	featureAgentProfiles: featurePageHead(
		'feature-agent-profiles',
		'Agent profiles: scoped identities for AI agents | Kody',
	),
	featureContext: featurePageHead(
		'feature-context',
		'Execution contexts: run agent work on your machine | Kody',
	),
	featureEmail: featurePageHead(
		'feature-email',
		'Email for your AI agents | Kody',
	),
	featureFiles: featurePageHead(
		'feature-files',
		'Workspace files for you and your AI agents | Kody',
	),
	solutions: {
		...publicPageHead('solutions', publicOgPages.solutions.ogTitle, {
			links: [markdownAlternate('/solutions')],
		}),
		description: publicOgPages.solutions.ogDescription,
	},
	internalTools: {
		...publicPageHead(
			'internal-tools',
			'Internal Tools Built by AI Agents, Governed in One Place | Kody',
			{
				links: [
					markdownAlternate('/for/internal-tools'),
					{
						rel: 'stylesheet',
						hrefPath: '/internal-tools.css',
						sameOrigin: true,
					},
				],
			},
		),
		description: publicOgPages['internal-tools'].ogDescription,
	},
	partners: publicPageHead('partners', 'Become a Kody Partner', {
		imagePath: '/images/partners/paper-plane.png',
	}),
	adminPartners: titleOnly('Kody Partners'),
	pricing: publicPageHead('pricing', 'Pricing'),
	withTanStack: featurePageHead('with-tanstack', 'Kody + TanStack', 'tanstack'),
	faq: publicPageHead('faq', 'FAQ'),
	n8nAlternatives: acquisitionHead,
	mcpGateway: acquisitionHead,
	sharedMemory: acquisitionHead,
	gmail: acquisitionHead,
	customTools: acquisitionHead,
	composioAlternatives: acquisitionHead,
	slack: acquisitionHead,
	scheduledWorkflows: acquisitionHead,
	claudeIntegrations: acquisitionHead,
	useCases: acquisitionHead,
	automation: acquisitionHead,
	caseStudies: publicPageHead('case-studies', 'Case studies'),
	believe: publicPageHead('believe', 'What we believe'),
	withAgent: withAgentHead,
	forAudience: forAudienceHead,
	support: publicPageHead('support', 'Support'),
	about: publicPageHead('about', 'About Kody'),
	newsletter: publicPageHead('newsletter', "What's New in Kody newsletter"),
	newsletterConfirm: titleOnly('Confirm your subscription'),
	brandGuide: publicPageHead('brand-guide', 'Brand guide'),
	contact: publicPageHead('contact', 'Contact Kody'),
	privacy: publicPageHead('privacy', 'Privacy'),
	terms: publicPageHead('terms', 'Terms'),
	discord: publicPageHead('discord', 'Discord'),
	resetPassword: publicPageHead('reset-password', 'Reset password'),
	orgInviteJoin: ({ loaderData }) => {
		const join = loaderData?.orgInviteJoin
		if (join?.ok) {
			const name = join.org.displayName?.trim() || join.org.slug
			return titleOnly(`You're invited to ${name}`)
		}
		return titleOnly('Invite link')
	},
	orgDirectInvite: ({ loaderData }) => {
		const invite = loaderData?.orgDirectInvite
		if (invite?.ok) {
			const name = invite.org.displayName?.trim() || invite.org.slug
			return titleOnly(`You're invited to ${name}`)
		}
		return titleOnly('Invite')
	},
	verify: titleOnly('Two-factor authentication'),
	connectOauth: ({ loaderData }) => {
		const provider = loaderData?.connectOauth?.provider?.trim()
		return titleOnly(provider ? `Connect ${provider}` : 'Connect an account')
	},
	connectSecrets: titleOnly('Allow secret hosts'),
	connectCredential: titleOnly('Add a credential'),
	connectSecretSet: titleOnly('Set secret'),
	connectWebhookApply: titleOnly('Approve webhook apply destination'),
	oauthAuthorize: titleOnly('Authorize access'),
	device: titleOnly('Sign in on a device'),
	agentClaim: titleOnly('Connect an agent'),
	packageAppOauthAuthorize: titleOnly('Allow package app'),
	packageAppDeviceSignIn: titleOnly('Sign in with another device'),
	accountDeviceSignIn: titleOnly('Sign in with another device'),
	desktopDownload: titleOnly('Download Kody'),
	oauthCallback: titleOnly('OAuth callback'),
} as const satisfies Record<string, DocumentHeadResolver>

const orgDocumentHeads = {
	orgActivity: titleOnly('Activity'),
	orgAgents: ({ pathname }) => {
		const rest = pathname.split('/-/agents/')[1]?.replace(/\/$/, '') ?? ''
		if (rest === 'new') return titleOnly('Connect an agent')
		if (rest === 'usage') return titleOnly('Connection usage')
		if (rest.startsWith('new/')) {
			const agent = rest.slice('new/'.length).split('/')[0] ?? ''
			let decoded = agent
			try {
				decoded = decodeURIComponent(agent)
			} catch {
				decoded = agent
			}
			return titleOnly(
				isAccountConnectionAgent(decoded)
					? `Connect ${onboardingAgentLabel(decoded)}`
					: 'Connect an agent',
			)
		}
		return titleOnly('Agents')
	},
	orgCredentials: titleOnly('Credentials'),
	orgCredentialNew: titleOnly('Add a credential'),
	orgCredentialLocalReads: titleOnly('Turn on local reads'),
	orgExecutionContexts: titleOnly('Execution contexts'),
	orgProfiles: titleOnly('Agent profiles'),
	orgEmail: titleOnly('Email inbox'),
	orgIntegrations: titleOnly('Integrations'),
	orgJobs: titleOnly('Jobs'),
	orgMcpServers: titleOnly('MCP servers'),
	orgMemories: titleOnly('Memories'),
	orgChat: titleOnly('Kody Chat'),
	orgFollows: titleOnly('Follows'),
	orgOverview: titleOnly('Overview'),
	orgRepositories: titleOnly('Repositories'),
	orgRepositoryNew: titleOnly('New repository'),
	orgSecretProviders: titleOnly('Secret providers'),
	orgSecrets: titleOnly('Secrets'),
	orgWaiting: titleOnly('Waiting'),
	orgWebhooks: titleOnly('Webhooks'),
	orgWorkflows: titleOnly('Workflows'),
	// Static `/-/` outranks `/@:username/:kodyId/settings` (kodyId would be `-`).
	orgSettings: titleOnly('Settings'),
	orgMembers: titleOnly('Members'),
	orgTeams: titleOnly('Teams'),
	orgGrants: titleOnly('Grants'),
	orgCollaborators: titleOnly('Collaborators'),
	accountOrganizationsNew: titleOnly('Create organization'),
} as const satisfies Record<string, DocumentHeadResolver>

const documentHeads = { ...routeDocumentHeads, ...orgDocumentHeads } as const
export type DocumentHeadKey = keyof typeof documentHeads

/** The native route selects metadata. This function never matches URL paths. */
export function resolveDocumentHead(
	key: DocumentHeadKey,
	pathname: string,
	loaderData?: Partial<AppLoaderData>,
	search = '',
	params: Record<string, string | undefined> = {},
): DocumentHeadDescriptor {
	const resolver: DocumentHeadResolver = documentHeads[key]
	const descriptor =
		typeof resolver === 'function'
			? resolver({ pathname, search, params, loaderData })
			: resolver

	const description = descriptor.description ?? descriptor.og?.description
	if (description === undefined) return descriptor
	return { ...descriptor, description }
}

/**
 * Bump when the shared OG renderer changes how every card looks. X, Slack and
 * Discord cache unfurl images by URL, so a new query value makes them refetch.
 * The OG handlers ignore the param.
 */
const OG_IMAGE_VERSION = '3'

const relativeBase = 'https://kody.local'

function withOgImageVersion(path: string): string {
	const url = new URL(path, relativeBase)
	if (url.origin !== relativeBase) return path
	url.searchParams.set('v', OG_IMAGE_VERSION)
	return `${url.pathname}${url.search}${url.hash}`
}

export function absolutizeDocumentHead(
	descriptor: DocumentHeadDescriptor,
	origin: string,
): ResolvedDocumentHead {
	const toAbsolute = (path: string) => new URL(path, origin).href

	return {
		title: descriptor.title,
		description: descriptor.description,
		canonicalUrl: descriptor.canonicalPath
			? toAbsolute(descriptor.canonicalPath)
			: undefined,
		og: descriptor.og
			? {
					title: descriptor.og.title,
					description: descriptor.og.description,
					imageUrl: toAbsolute(withOgImageVersion(descriptor.og.imagePath)),
				}
			: undefined,
		article: descriptor.article,
		links: descriptor.links?.map((link) => ({
			rel: link.rel,
			href: link.sameOrigin ? link.hrefPath : toAbsolute(link.hrefPath),
			type: link.type,
			title: link.title,
		})),
	}
}

function withAgentHead({
	pathname,
}: {
	pathname: string
}): DocumentHeadDescriptor {
	const agent = findWithAgentByPathname(pathname)
	if (!agent) return titleOnly('Agent not found')
	const title = `Kody for ${agent.name} | Kody`
	return {
		title,
		description: agent.pitch,
		canonicalPath: withAgentHref(agent.slug),
		og: { title, description: agent.pitch, imagePath: '/og/home.png' },
	}
}

function forAudienceHead({
	pathname,
}: {
	pathname: string
}): DocumentHeadDescriptor {
	const audience = findForAudience(pathname.replace(/^\/for\//, ''))
	if (!audience) return { title: NOT_FOUND_DOCUMENT_TITLE }
	const title = `Kody for ${audience.name}`
	return {
		title: `${title} | Kody`,
		description: forAudienceDescription(audience),
		canonicalPath: forAudienceHref(audience.slug),
		links: [markdownAlternate(forAudienceHref(audience.slug))],
		og: {
			title: `${audience.headline} | ${title}`,
			description: forAudienceDescription(audience),
			// Keep publishing the URL that older Workers can serve on rollback.
			imagePath:
				audience.slug === 'business'
					? '/og/business.png'
					: `/og/for-${audience.slug}.png`,
		},
	}
}

function acquisitionHead({
	pathname,
}: {
	pathname: string
}): DocumentHeadDescriptor {
	const page = acquisitionPageSummaries.find((entry) => entry.path === pathname)
	if (!page) return { title: NOT_FOUND_DOCUMENT_TITLE }
	const title = `${page.title} | Kody`
	return {
		title,
		description: page.description,
		canonicalPath: page.path,
		og: { title, description: page.description, imagePath: '/og/home.png' },
	}
}
