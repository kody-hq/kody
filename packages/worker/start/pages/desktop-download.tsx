import { css } from '@tokenami/css'
import { useSyncExternalStore } from 'react'
import {
	desktopArchFromClientHints,
	desktopArchName,
	desktopDownloadHref,
	desktopDownloadTargets,
	desktopPlatformNames,
	desktopReleasesLatestUrl,
	desktopWindowsSignerCertUrl,
	desktopWindowsSignerTrustCommand,
	resolveDesktopArch,
	type DesktopArch,
	type DesktopDownloadTarget,
	type DesktopPlatform,
} from '#app/desktop-download.ts'
import {
	cardCss,
	cardTitleCss,
	descriptionCss,
	pageDescriptionCss,
	pageHeaderCss,
	pageTitleCss,
	sectionTitleCss,
	stackedPageCss,
} from '#universal/styles/style-primitives.ts'
import { colors, radius, spacing } from '#universal/styles/tokens.ts'
import { Button } from '../components/button.tsx'
import { TextLink } from '../components/text-link.tsx'
import type { DesktopDownloadPageData } from '../server/desktop-download-page.ts'

type UserAgentData = {
	getHighEntropyValues?: (
		hints: Array<string>,
	) => Promise<{ architecture?: string; bitness?: string }>
}

/**
 * The page shell and every link render on the server. The browser's
 * architecture hint is the only client input, and only Chromium (which sends
 * `Sec-CH-UA`) waits for it, inside space the recommendation already holds.
 */
export function DesktopDownloadPage({
	data,
}: {
	data: DesktopDownloadPageData
}) {
	const { platform } = data
	const waitsForHint = data.clientHints && !data.arch
	const resolvedHint = useSyncExternalStore(
		subscribeArchitectureHint,
		readArchitectureHint,
		readServerArchitectureHint,
	)
	const hint = waitsForHint ? resolvedHint : { arch: null }
	const target =
		platform && hint
			? { platform, arch: resolveDesktopArch({ ...data, platform }, hint.arch) }
			: null
	return (
		<section {...css(stackedPageCss)}>
			<header {...css(pageHeaderCss)}>
				<h1 {...css(pageTitleCss)}>Download Kody</h1>
				<p {...css(pageDescriptionCss)}>
					The desktop app runs your Kody packages on this computer and keeps
					itself up to date.
				</p>
			</header>
			{platform ? <Recommendation platform={platform} target={target} /> : null}
			{platform === 'win' ? <WindowsTrustInstructions /> : null}
			<section {...css({ '--display': 'grid', '--gap': spacing.sm })}>
				<h2 {...css(sectionTitleCss)}>All downloads</h2>
				<ul
					{...css({
						'--margin': 0,
						'--padding': 0,
						'--list-style': 'none',
						'--display': 'grid',
						'--gap': spacing.xs,
					})}
				>
					{desktopDownloadTargets.map((item) => (
						<li key={`${item.platform}-${item.arch}`}>
							<TextLink href={desktopDownloadHref(item)} reloadDocument>
								{desktopPlatformNames[item.platform]} ({desktopArchName(item)})
							</TextLink>
						</li>
					))}
				</ul>
				<p {...css(descriptionCss)}>
					Every file, checksum, and release note is on the{' '}
					<TextLink href={desktopReleasesLatestUrl} reloadDocument>
						latest release
					</TextLink>
					.
				</p>
			</section>
		</section>
	)
}

function Recommendation({
	platform,
	target,
}: {
	platform: DesktopPlatform
	target: DesktopDownloadTarget | null
}) {
	const other: DesktopDownloadTarget | null = target && {
		platform,
		arch: target.arch === 'arm64' ? 'x64' : 'arm64',
	}
	return (
		<div {...css(cardCss)} aria-busy={target ? undefined : true}>
			<h2 {...css(cardTitleCss)}>Kody for {desktopPlatformNames[platform]}</h2>
			{/* Fixed line boxes keep the card the same size before and after the hint. */}
			<p {...css(descriptionCss, lineCss)}>
				{target ? `${desktopArchName(target)} build` : '\u00a0'}
			</p>
			<div>
				{target ? (
					<Button
						variant="primary"
						size="lg"
						href={desktopDownloadHref(target)}
						reloadDocument
						mobileFullWidth
						data-testid="desktop-download-primary"
					>
						Download for {desktopPlatformNames[platform]}
					</Button>
				) : (
					<Button variant="primary" size="lg" disabled mobileFullWidth>
						Download for {desktopPlatformNames[platform]}
					</Button>
				)}
			</div>
			<p {...css(descriptionCss, alternativeLineCss)}>
				{other ? (
					<>
						{desktopArchName(other)} {desktopPlatformNames[platform]}?{' '}
						<TextLink
							href={desktopDownloadHref(other)}
							reloadDocument
							data-testid="desktop-download-other"
						>
							Get the {desktopArchName(other)} build
						</TextLink>
					</>
				) : (
					'\u00a0'
				)}
			</p>
		</div>
	)
}

function WindowsTrustInstructions() {
	return (
		<section
			{...css(cardCss, { '--min-width': '0' })}
			data-testid="desktop-download-windows-trust"
		>
			<h2 {...css(cardTitleCss)}>Before you install on Windows</h2>
			<p {...css(descriptionCss)}>
				Current Windows builds are sideload-signed. Windows requires you to
				trust the Kody signing certificate once before App Installer enables the
				Install button.
			</p>
			<ol
				{...css(descriptionCss, {
					'--padding-inline-start': spacing.lg,
					'--display': 'grid',
					'--gap': spacing.sm,
				})}
			>
				<li>
					Download{' '}
					<TextLink href={desktopWindowsSignerCertUrl} reloadDocument>
						Kody-win-signer.cer
					</TextLink>{' '}
					from the official Kody release.
				</li>
				<li {...css({ '--min-width': '0' })}>
					Open PowerShell as Administrator, go to your Downloads folder (or
					where you saved the certificate), and run:
					<pre
						{...css({
							'--margin': `${spacing.xs} 0 0`,
							'--padding': spacing.sm,
							'--background-color': colors.background,
							'--border': `1px solid ${colors.borderSubtle}`,
							'--border-radius': radius.md,
							'--overflow-x': 'auto',
						})}
					>
						<code>{desktopWindowsSignerTrustCommand}</code>
					</pre>
				</li>
				<li>
					Open the downloaded <code>.appinstaller</code> file and click{' '}
					<strong>Install</strong>.
				</li>
			</ol>
		</section>
	)
}

const lineCss = { '--min-height': '1lh' }
// The alternative wraps on phones for the longer architecture names, so it
// always holds two lines there.
const alternativeLineCss = {
	'--min-height': '1lh',
	'--mobile_min-height': '2lh',
}

type ArchitectureHint = { arch: DesktopArch | null }
let architectureHint: ArchitectureHint | null = null
const architectureHintListeners = new Set<() => void>()
let architectureHintRequested = false

function subscribeArchitectureHint(notify: () => void) {
	architectureHintListeners.add(notify)
	if (!architectureHintRequested) {
		architectureHintRequested = true
		void requestArchitectureHint().then((arch) => {
			architectureHint = { arch }
			for (const listener of architectureHintListeners) listener()
		})
	}
	return () => {
		architectureHintListeners.delete(notify)
	}
}

function readArchitectureHint() {
	return architectureHint
}

function readServerArchitectureHint() {
	return null
}

async function requestArchitectureHint() {
	const userAgentData = (
		navigator as Navigator & { userAgentData?: UserAgentData }
	).userAgentData
	try {
		const values = await userAgentData?.getHighEntropyValues?.([
			'architecture',
			'bitness',
		])
		return values ? desktopArchFromClientHints(values) : null
	} catch {
		return null
	}
}
