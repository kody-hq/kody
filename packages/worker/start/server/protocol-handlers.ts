// effect-edge: TanStack Start protocol route callbacks
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { legacy } from '@kody-internal/shared/effect/legacy.ts'
import { getStartRequestEnv } from './request-env.ts'
import {
	createRobotsTxtHandler,
	createSitemapHandler,
	createAuthMarkdownHandler,
	createMcpServerCardHandler,
	createApiCatalogHandler,
	createAgentSkillsIndexHandler,
	createAgentSkillMarkdownHandler,
	createSecurityTxtHandler,
	createOpenaiAppsChallengeHandler,
} from '#app/handlers/agent-discovery.ts'
import { createAppleAppSiteAssociationHandler } from '#app/desktop-app-links.ts'
import { createDesktopDownloadHandler } from '#app/handlers/desktop-download.ts'
import { createHealthHandler } from '#app/handlers/health.ts'
import { createHealthComponentsHandler } from '#app/handlers/health-components.ts'
import { createSentryTunnelHandler } from '#app/handlers/sentry-tunnel.ts'
import { createOgPageImageHandler } from '#app/handlers/og-page-image.ts'
import {
	createBlogRssHandler,
	createBlogPostMarkdownHandler,
	createBlogPostOgImageHandler,
} from '#app/handlers/blog.ts'
import {
	createDocsMarkdownHandler,
	createDocsLlmsTxtHandler,
	createDocsConnectMarkdownHandler,
	createDocDetailMarkdownHandler,
	createDocDetailOgImageHandler,
	createLlmsTxtHandler,
} from '#app/handlers/docs.ts'
import { createYoutubeThumbHandler } from '#app/handlers/youtube-thumb.ts'
import { createBlogImageHandler } from '#app/handlers/blog-image.ts'
import { createAccountExportHandler } from '#app/handlers/account-export.ts'
import { createAccountPackagesApiHandler } from '#app/handlers/account-packages.ts'
import { createMcpServerLogoHandler } from '#app/handlers/mcp-server-logo.ts'
import { createAccountMcpServersOauthCallbackHandler } from '#app/handlers/account-mcp-servers.ts'
import { createAccountMemoriesExportHandler } from './memories-export.ts'
import {
	createCommunityDetailRawHandler,
	createCommunityPackageRawHandler,
} from '#app/handlers/package-files-raw.ts'
import {
	createCommunityPackageAssetHandler,
	createCommunityDetailAssetHandler,
} from '#app/handlers/package-readme-assets.ts'
import { createCommunityIconHandler } from '#app/handlers/community-icon.ts'
import { createCommunityPackageIconHandler } from '#app/handlers/community-package-icon.ts'
import { createAccountRepoIconHandler } from '#app/handlers/account-repo-icon.ts'
import { createIntegrationLogoHandler } from '#app/handlers/integration-logo.ts'
import { createProviderMarkLogoHandler } from '#app/handlers/provider-mark-logo.ts'
import { createCommunityDetailOgImageHandler } from '#app/handlers/community-detail.ts'
import { createOrgAvatarHandler } from '#app/handlers/org-avatar.ts'
import { createProfileAvatarHandler } from '#app/handlers/profile-avatar.ts'
import { createProfileOgImageHandler } from '#app/handlers/profile.ts'
import { createWebhookIngressHandler } from '#app/handlers/webhook-ingress.ts'
import { createStripeWebhookHandler } from '#app/handlers/stripe-webhook.ts'
import { createAuthHandler } from '#app/handlers/auth.ts'
import { createAuthProviderCallbackHandler } from '#app/handlers/auth-provider.ts'
import { createSessionHandler } from '#app/handlers/session.ts'

export const robotsTxtHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createRobotsTxtHandler', () =>
			createRobotsTxtHandler(getStartRequestEnv())({ request }),
		),
	)

export const sitemapHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createSitemapHandler', () =>
			createSitemapHandler(getStartRequestEnv())({ request }),
		),
	)

export const authMarkdownHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createAuthMarkdownHandler', () =>
			createAuthMarkdownHandler(getStartRequestEnv())({ request }),
		),
	)

export const mcpServerCardHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createMcpServerCardHandler', () =>
			createMcpServerCardHandler(getStartRequestEnv())({ request }),
		),
	)

export const apiCatalogHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createApiCatalogHandler', () =>
			createApiCatalogHandler(getStartRequestEnv())({ request }),
		),
	)

export const agentSkillsIndexHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createAgentSkillsIndexHandler', () =>
			createAgentSkillsIndexHandler(getStartRequestEnv())({ request }),
		),
	)

export const agentSkillMarkdownHttp = ({
	params,
}: {
	request: Request
	params: { skillId: string }
}) =>
	runEdge(
		legacy('createAgentSkillMarkdownHandler', () =>
			createAgentSkillMarkdownHandler(getStartRequestEnv())({
				params: { skillId: params.skillId },
			}),
		),
	)

export const securityTxtHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createSecurityTxtHandler', () =>
			createSecurityTxtHandler(getStartRequestEnv())({ request }),
		),
	)

export const openaiAppsChallengeHttp = () =>
	runEdge(
		legacy('createOpenaiAppsChallengeHandler', () =>
			createOpenaiAppsChallengeHandler(getStartRequestEnv())(),
		),
	)

export const appleAppSiteAssociationHttp = () =>
	runEdge(
		legacy('createAppleAppSiteAssociationHandler', () =>
			createAppleAppSiteAssociationHandler()(),
		),
	)

export const desktopDownloadHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createDesktopDownloadHandler', () =>
			createDesktopDownloadHandler()({ request }),
		),
	)

export const healthHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createHealthHandler', () =>
			createHealthHandler(getStartRequestEnv())({ request }),
		),
	)

const healthCollectors = new WeakMap<
	Env,
	ReturnType<typeof createHealthComponentsHandler>
>()
export const healthComponentsHttp = () => {
	const bindings = getStartRequestEnv()
	let collector = healthCollectors.get(bindings)
	if (!collector) {
		collector = createHealthComponentsHandler(bindings)
		healthCollectors.set(bindings, collector)
	}
	return runEdge(legacy('createHealthComponentsHandler', () => collector()))
}

export const sentryTunnelHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createSentryTunnelHandler', () =>
			createSentryTunnelHandler(getStartRequestEnv())({ request }),
		),
	)

export const ogPageImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { page: string }
}) =>
	runEdge(
		legacy('createOgPageImageHandler', () =>
			createOgPageImageHandler(getStartRequestEnv())({
				request,
				params: { page: params.page },
			}),
		),
	)

export const blogRssHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createBlogRssHandler', () =>
			createBlogRssHandler(getStartRequestEnv())({ request }),
		),
	)

export const blogCategoryRssHttp = ({
	request,
	params,
}: {
	request: Request
	params: { category: string }
}) =>
	runEdge(
		legacy('createBlogRssHandler', () =>
			createBlogRssHandler(getStartRequestEnv())({
				request,
				category: params.category,
			}),
		),
	)

export const blogPostMarkdownHttp = ({
	params,
}: {
	request: Request
	params: { slug: string }
}) =>
	runEdge(
		legacy('createBlogPostMarkdownHandler', () =>
			createBlogPostMarkdownHandler(getStartRequestEnv())({
				params: { slug: params.slug },
			}),
		),
	)

export const blogPostOgImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { slug: string }
}) =>
	runEdge(
		legacy('createBlogPostOgImageHandler', () =>
			createBlogPostOgImageHandler(getStartRequestEnv())({
				request,
				params: { slug: params.slug },
			}),
		),
	)

export const docsMarkdownHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createDocsMarkdownHandler', () =>
			createDocsMarkdownHandler(getStartRequestEnv())({ request }),
		),
	)

export const docsLlmsTxtHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createDocsLlmsTxtHandler', () =>
			createDocsLlmsTxtHandler(getStartRequestEnv())({ request }),
		),
	)

export const docsConnectMarkdownHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createDocsConnectMarkdownHandler', () =>
			createDocsConnectMarkdownHandler(getStartRequestEnv())({ request }),
		),
	)

export const docDetailMarkdownHttp = ({
	request,
	params,
}: {
	request: Request
	params: { slug: string }
}) =>
	runEdge(
		legacy('createDocDetailMarkdownHandler', () =>
			createDocDetailMarkdownHandler(getStartRequestEnv())({
				request,
				params: { slug: params.slug },
			}),
		),
	)

export const docDetailOgImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { slug: string }
}) =>
	runEdge(
		legacy('createDocDetailOgImageHandler', () =>
			createDocDetailOgImageHandler(getStartRequestEnv())({
				request,
				params: { slug: params.slug },
			}),
		),
	)

export const llmsTxtHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createLlmsTxtHandler', () =>
			createLlmsTxtHandler(getStartRequestEnv())({ request }),
		),
	)

export const blogImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { slug: string; file: string }
}) =>
	runEdge(
		legacy('createBlogImageHandler', () =>
			createBlogImageHandler(getStartRequestEnv())({
				request,
				params: { slug: params.slug, file: params.file },
			}),
		),
	)

export const youtubeThumbHttp = ({
	request,
	params,
}: {
	request: Request
	params: { videoId: string }
}) =>
	runEdge(
		legacy('createYoutubeThumbHandler', () =>
			createYoutubeThumbHandler(getStartRequestEnv())({
				request,
				params: { videoId: params.videoId },
			}),
		),
	)

export const accountExportHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createAccountExportHandler', () =>
			createAccountExportHandler(getStartRequestEnv())({ request }),
		),
	)

export const accountPackagesHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createAccountPackagesApiHandler', () =>
			createAccountPackagesApiHandler(getStartRequestEnv())({ request }),
		),
	)

export const accountMcpServerLogoHttp = ({
	request,
	params,
}: {
	request: Request
	params: { serverId: string }
}) =>
	runEdge(
		legacy('createMcpServerLogoHandler', () =>
			createMcpServerLogoHandler(getStartRequestEnv())({
				request,
				params: { serverId: params.serverId },
			}),
		),
	)

export const accountMcpServersOauthCallbackHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createAccountMcpServersOauthCallbackHandler', () =>
			createAccountMcpServersOauthCallbackHandler(getStartRequestEnv())({
				request,
			}),
		),
	)

export const accountMemoriesExportHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(createAccountMemoriesExportHandler(getStartRequestEnv())({ request }))

export const communityDetailRawHttp = ({
	request,
	params,
}: {
	request: Request
	params: { listingId: string; _splat?: string }
}) =>
	runEdge(
		legacy('createCommunityDetailRawHandler', () =>
			createCommunityDetailRawHandler(getStartRequestEnv())({
				request,
				params: {
					listingId: params.listingId,
					relativePath: params._splat ?? '',
				},
			}),
		),
	)

export const communityPackageRawHttp = ({
	request,
	params,
}: {
	request: Request
	params: { username: string; kodyId: string; ref: string; _splat?: string }
}) =>
	runEdge(
		legacy('createCommunityPackageRawHandler', () =>
			createCommunityPackageRawHandler(getStartRequestEnv())({
				request,
				params: {
					username: params.username,
					kodyId: params.kodyId,
					ref: params.ref,
					relativePath: params._splat ?? '',
				},
			}),
		),
	)

export const communityPackageAssetHttp = ({
	request,
	params,
}: {
	request: Request
	params: { username: string; kodyId: string; _splat?: string }
}) =>
	runEdge(
		legacy('createCommunityPackageAssetHandler', () =>
			createCommunityPackageAssetHandler(getStartRequestEnv())({
				request,
				params: {
					username: params.username,
					kodyId: params.kodyId,
					relativePath: params._splat ?? '',
				},
			}),
		),
	)

export const communityDetailAssetHttp = ({
	params,
}: {
	request: Request
	params: { listingId: string; _splat?: string }
}) =>
	runEdge(
		legacy('createCommunityDetailAssetHandler', () =>
			createCommunityDetailAssetHandler(getStartRequestEnv())({
				params: {
					listingId: params.listingId,
					relativePath: params._splat ?? '',
				},
			}),
		),
	)

export const communityDetailIconHttp = ({
	request,
	params,
}: {
	request: Request
	params: { listingId: string; iconCommit: string }
}) =>
	runEdge(
		legacy('createCommunityIconHandler', () =>
			createCommunityIconHandler(getStartRequestEnv())({
				request,
				params: {
					listingId: params.listingId,
					iconCommit: params.iconCommit,
				},
			}),
		),
	)

export const communityPackageIconHttp = ({
	request,
	params,
}: {
	request: Request
	params: { username: string; kodyId: string; iconCommit: string }
}) =>
	runEdge(
		legacy('createCommunityPackageIconHandler', () =>
			createCommunityPackageIconHandler(getStartRequestEnv())({
				request,
				params: {
					username: params.username,
					kodyId: params.kodyId,
					iconCommit: params.iconCommit,
				},
			}),
		),
	)

export const accountRepoIconHttp = ({
	request,
	params,
}: {
	request: Request
	params: { repoId: string; iconCommit: string }
}) =>
	runEdge(
		legacy('createAccountRepoIconHandler', () =>
			createAccountRepoIconHandler(getStartRequestEnv())({
				request,
				params: {
					repoId: params.repoId,
					iconCommit: params.iconCommit,
				},
			}),
		),
	)

export const integrationLogoHttp = ({
	request,
	params,
}: {
	request: Request
	params: { integrationSlug: string }
}) =>
	runEdge(
		legacy('createIntegrationLogoHandler', () =>
			createIntegrationLogoHandler(getStartRequestEnv())({
				request,
				params: { integrationSlug: params.integrationSlug },
			}),
		),
	)

export const providerMarkLogoHttp = ({
	params,
}: {
	request: Request
	params: { slug: string }
}) =>
	runEdge(
		legacy('createProviderMarkLogoHandler', () =>
			createProviderMarkLogoHandler(getStartRequestEnv())({
				params: { slug: params.slug },
			}),
		),
	)

export const communityDetailOgImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { listingId: string }
}) =>
	runEdge(
		legacy('createCommunityDetailOgImageHandler', () =>
			createCommunityDetailOgImageHandler(getStartRequestEnv())({
				request,
				params: { listingId: params.listingId },
			}),
		),
	)

export const orgAvatarHttp = ({
	request,
	params,
}: {
	request: Request
	params: { orgSlug: string; hash: string; ext: string }
}) =>
	runEdge(
		legacy('createOrgAvatarHandler', () =>
			createOrgAvatarHandler(getStartRequestEnv())({
				request,
				params: {
					orgSlug: params.orgSlug,
					hash: params.hash,
					ext: params.ext,
				},
			}),
		),
	)

export const profileAvatarHttp = ({
	request,
	params,
}: {
	request: Request
	params: { username: string; hash: string; ext: string }
}) =>
	runEdge(
		legacy('createProfileAvatarHandler', () =>
			createProfileAvatarHandler(getStartRequestEnv())({
				request,
				params: {
					username: params.username,
					hash: params.hash,
					ext: params.ext,
				},
			}),
		),
	)

export const profileOgImageHttp = ({
	request,
	params,
}: {
	request: Request
	params: { username: string }
}) =>
	runEdge(
		legacy('createProfileOgImageHandler', () =>
			createProfileOgImageHandler(getStartRequestEnv())({
				request,
				params: { username: params.username },
			}),
		),
	)

export const webhookIngressHttp = ({
	request,
}: {
	request: Request
	params: {
		username: string
		packageKodyId: string
		webhookName: string
		urlSecret: string
	}
}) =>
	runEdge(
		legacy('createWebhookIngressHandler', () =>
			createWebhookIngressHandler(getStartRequestEnv())({ request }),
		),
	)

export const stripeWebhookHttp = ({
	request,
}: {
	request: Request
	params: {}
}) =>
	runEdge(
		legacy('createStripeWebhookHandler', () =>
			createStripeWebhookHandler(getStartRequestEnv())({ request }),
		),
	)

export const authHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createAuthHandler', () =>
			createAuthHandler(getStartRequestEnv())({ request }),
		),
	)

export const authProviderCallbackHttp = ({
	request,
	params,
}: {
	request: Request
	params: { provider: string }
}) =>
	runEdge(
		legacy('createAuthProviderCallbackHandler', () =>
			createAuthProviderCallbackHandler(getStartRequestEnv())({
				request,
				params: { provider: params.provider },
			}),
		),
	)

export const sessionHttp = ({ request }: { request: Request; params: {} }) =>
	runEdge(
		legacy('createSessionHandler', () =>
			createSessionHandler(getStartRequestEnv())({ request }),
		),
	)
