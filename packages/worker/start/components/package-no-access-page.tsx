/** @jsxImportSource @emotion/react */
import { useHomeHref } from './use-home-href.ts'
import { Button } from './button.tsx'
import { PublicPackageSecurityAuditSection } from './package-security-audit-report.tsx'
import type { PackageSecurityAuditView } from '#universal/package-security-audit-rubric.ts'
import { publicAsset } from '../public-assets.ts'
import { CopyTextButton } from './copy-text-button.tsx'
import { ErrorAgentPromptButton } from './error-agent-prompt-button.tsx'
import { routes } from '#universal/routes.ts'
import { buildPackageNoAccessErrorAgentPrompt } from '#universal/error-agent-prompt-presets.ts'
import { colors, typography } from '#universal/styles/tokens.ts'
import {
	illustratedErrorActionsCss,
	illustratedErrorCopyCss,
	illustratedErrorHeadingCss,
	illustratedErrorImageCss,
	illustratedErrorPageCss,
} from '#client/illustrated-error-page.ts'
import { layoutMaxWidths } from '#universal/styles/style-primitives.ts'

export type PackageNoAccessPageProps = {
	username: string
	kodyId: string
	packageName: string
	viewerUsername: string
	/** Canonical hosted origin for an internet-visible app. */
	packageAppHref?: string | null
	/** Public graded audit of an internet-visible package. */
	securityAudit?: PackageSecurityAuditView | null
}

/**
 * Signed-in visitor reached a real package they cannot open. Never reuse the
 * illustrated 404 — a shared private-app handoff must not look unpublished.
 */
export function PackageNoAccessPage(props: PackageNoAccessPageProps) {
	const {
		username,
		kodyId,
		packageName,
		viewerUsername,
		packageAppHref,
		securityAudit,
	} = props
	const homeHref = useHomeHref()
	const packageHref = routes.communityPackage.href({ username, kodyId })
	const sharingDocsHref = routes.docDetail.href({ slug: 'package-sharing' })
	const requestMessage = [
		`Hi, please grant me Use on package ${packageName}`,
		`and Use on its hosted app (app:execute),`,
		`so I can open the package page and the package app.`,
		`(I'm @${viewerUsername}).`,
		`Package page: ${packageHref}`,
	].join(' ')
	const prompt = buildPackageNoAccessErrorAgentPrompt({
		path: packageHref,
		packageName,
		ownerUsername: username,
		viewerUsername,
	})

	return (
		<section data-testid="package-no-access-page" css={illustratedErrorPageCss}>
			<img
				src={publicAsset('/images/kody-404-disappointed.png')}
				alt="Kody looking disappointed, holding an Ethernet plug and a USB-C cable that do not match"
				width={1254}
				height={1254}
				css={illustratedErrorImageCss}
			/>
			<h1 css={illustratedErrorHeadingCss}>You don't have access</h1>
			<p css={illustratedErrorCopyCss}>
				<code css={packageNameCss}>{packageName}</code> is real, but your
				account (@{viewerUsername}) cannot open it. Ask the @{username} owner to
				grant you Use on this package and Use on its hosted app (app:execute).
				An org invite alone is not enough unless those grants come with it.
			</p>
			<nav aria-label="What to try next" css={illustratedErrorActionsCss}>
				{packageAppHref ? (
					<Button
						href={packageAppHref}
						data-testid="package-app-origin-link"
						variant="primary"
						size="lg"
					>
						Open the app
					</Button>
				) : null}
				<CopyTextButton
					value={requestMessage}
					idleLabel="Copy access request"
					copiedLabel="Copied"
					variant="pill"
					ariaLabel="Copy an access request message for the package owner"
				/>
				<Button href={sharingDocsHref} variant="primary">
					How sharing works
				</Button>
				<Button href={homeHref} variant="secondary">
					Go home
				</Button>
			</nav>
			<ErrorAgentPromptButton prompt={prompt} />
			{securityAudit ? (
				<div css={securityAuditCss}>
					<PublicPackageSecurityAuditSection audit={securityAudit} />
				</div>
			) : null}
		</section>
	)
}

const packageNameCss = {
	fontFamily: typography.fontFamilyMono,
	fontSize: '0.95em',
	color: colors.text,
}

const securityAuditCss = {
	width: '100%',
	maxWidth: layoutMaxWidths.narrow,
	textAlign: 'left' as const,
}
