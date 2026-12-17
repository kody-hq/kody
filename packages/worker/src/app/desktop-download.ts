/**
 * Shareable desktop install entry point helpers.
 *
 * Canonical downloads live on `kody-hq/kody-desktop` releases. `/download` is an
 * unlisted page that recommends a build. With valid platform and architecture
 * overrides, it redirects to a tag-specific installer; if the tag lookup fails
 * or `page=1` is set, it redirects to the latest release page instead.
 * The latest tag comes from the releases page redirect rather than the GitHub
 * REST API, whose unauthenticated limit of 60 requests an hour per IP is
 * exhausted on shared Worker egress. The release publisher keeps the release
 * in draft until every platform and architecture has its installer, so the
 * tag and the platform naming convention are enough to build the asset URL.
 */

export const desktopReleasesLatestUrl =
	'https://github.com/kody-hq/kody-desktop/releases/latest'

export const desktopWindowsSignerCertUrl =
	'https://github.com/kody-hq/kody-desktop/releases/latest/download/Kody-win-signer.cer'

export const desktopWindowsSignerTrustCommand =
	'Import-Certificate -FilePath .\\Kody-win-signer.cer -CertStoreLocation Cert:\\LocalMachine\\TrustedPeople'

const desktopReleaseDownloadBase =
	'https://github.com/kody-hq/kody-desktop/releases/download'

export type DesktopPlatform = 'mac' | 'win' | 'linux'
export type DesktopArch = 'arm64' | 'x64'

export type DesktopDownloadTarget = {
	platform: DesktopPlatform
	arch: DesktopArch
}

export type DesktopInstallerAsset = {
	version: string
	assetName: string
}

/**
 * Tag-specific asset URLs stay valid after a newer release becomes latest, so
 * a cached `/download` Location cannot 404 when the feed moves forward.
 */
export function desktopAssetDownloadUrl(asset: DesktopInstallerAsset): string {
	return `${desktopReleaseDownloadBase}/v${asset.version}/${asset.assetName}`
}

/** A direct-download target requires both overrides to be valid. */
export function explicitDesktopDownloadTarget(input: {
	platform?: string | null
	arch?: string | null
}): DesktopDownloadTarget | null {
	const platform = normalizePlatform(input.platform)
	const arch = normalizeArch(input.arch)
	return platform && arch ? { platform, arch } : null
}

export type DesktopDownloadChoice = {
	platform: DesktopPlatform | null
	/** Set by `?arch`; the browser's architecture hint cannot change it. */
	arch: DesktopArch | null
	/** Architecture token in the User-Agent, used when there is no better hint. */
	agentArch: DesktopArch | null
}

/** What the server knows before the page runs: overrides, then the User-Agent. */
export function desktopDownloadChoice(input: {
	userAgent?: string | null
	platform?: string | null
	arch?: string | null
}): DesktopDownloadChoice {
	return {
		platform:
			normalizePlatform(input.platform) ?? detectPlatform(input.userAgent),
		arch: normalizeArch(input.arch),
		agentArch: detectArch(input.userAgent),
	}
}

/** `navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness'])`. */
export function desktopArchFromClientHints(values: {
	architecture?: string
	bitness?: string
}): DesktopArch | null {
	if (values.bitness !== '64') return null
	if (values.architecture === 'arm') return 'arm64'
	if (values.architecture === 'x86') return 'x64'
	return null
}

/**
 * Mac browsers report "Intel Mac OS X" even on Apple Silicon. Macs have
 * shipped with Apple Silicon since 2020, so an unhinted Mac gets arm64 with
 * an Intel link beside it. Other platforms default to x64.
 */
export function defaultDesktopArch(platform: DesktopPlatform): DesktopArch {
	return platform === 'mac' ? 'arm64' : 'x64'
}

export function resolveDesktopArch(
	choice: DesktopDownloadChoice & { platform: DesktopPlatform },
	hintedArch: DesktopArch | null,
): DesktopArch {
	return (
		choice.arch ??
		hintedArch ??
		choice.agentArch ??
		defaultDesktopArch(choice.platform)
	)
}

export function desktopDownloadHref({
	platform,
	arch,
}: DesktopDownloadTarget): string {
	return `/download?platform=${platform}&arch=${arch}`
}

export const desktopPlatformNames: Record<DesktopPlatform, string> = {
	mac: 'Mac',
	win: 'Windows',
	linux: 'Linux',
}

export function desktopArchName({
	platform,
	arch,
}: DesktopDownloadTarget): string {
	if (platform === 'mac') return arch === 'arm64' ? 'Apple Silicon' : 'Intel'
	return arch === 'arm64' ? 'Arm64' : 'x64'
}

export const desktopDownloadTargets: Array<DesktopDownloadTarget> = (
	['mac', 'win', 'linux'] as const
).flatMap((platform) =>
	(['arm64', 'x64'] as const).map((arch) => ({ platform, arch })),
)

export function versionFromDesktopReleaseTag(tagName: string): string | null {
	if (!tagName.startsWith('v')) return null
	const version = tagName.slice(1)
	if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) return null
	return version
}

/**
 * Reads the tag from the `releases/latest` redirect Location, for example
 * `https://github.com/kody-hq/kody-desktop/releases/tag/v0.1.83`.
 */
export function versionFromDesktopLatestLocation(
	location: string | null,
): string | null {
	if (!location) return null
	const match = /\/releases\/tag\/([^/?#]+)$/.exec(
		new URL(location, desktopReleasesLatestUrl).pathname,
	)
	return match
		? versionFromDesktopReleaseTag(decodeURIComponent(match[1]!))
		: null
}

export function desktopInstallerAsset(
	version: string,
	target: DesktopDownloadTarget,
): DesktopInstallerAsset {
	return { version, assetName: desktopInstallerAssetName(version, target) }
}

// Windows installs through the App Installer file, which keeps the MSIX
// updated from the latest release.
function desktopInstallerAssetName(
	version: string,
	{ platform, arch }: DesktopDownloadTarget,
): string {
	if (platform === 'mac') return `Kody-${version}-mac-${arch}.dmg`
	if (platform === 'win') return `Kody-win-${arch}.appinstaller`
	return `Kody-${version}-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`
}

function normalizePlatform(
	value: string | null | undefined,
): DesktopPlatform | null {
	if (!value) return null
	const normalized = value.trim().toLowerCase()
	if (normalized === 'mac' || normalized === 'macos' || normalized === 'darwin')
		return 'mac'
	if (
		normalized === 'win' ||
		normalized === 'windows' ||
		normalized === 'win32'
	)
		return 'win'
	if (normalized === 'linux') return 'linux'
	return null
}

function normalizeArch(value: string | null | undefined): DesktopArch | null {
	if (!value) return null
	const normalized = value.trim().toLowerCase()
	if (
		normalized === 'arm64' ||
		normalized === 'aarch64' ||
		normalized === 'arm'
	)
		return 'arm64'
	if (
		normalized === 'x64' ||
		normalized === 'amd64' ||
		normalized === 'x86_64' ||
		normalized === 'intel'
	)
		return 'x64'
	return null
}

function detectPlatform(
	userAgent: string | null | undefined,
): DesktopPlatform | null {
	const ua = (userAgent ?? '').slice(0, 512).toLowerCase()
	if (!ua) return null
	if (ua.includes('android')) return null
	if (ua.includes('iphone') || ua.includes('ipad') || ua.includes('ipod'))
		return null
	if (ua.includes('mac os x') || ua.includes('macintosh')) return 'mac'
	if (ua.includes('windows')) return 'win'
	if (ua.includes('linux') || ua.includes('cros')) return 'linux'
	return null
}

function detectArch(userAgent: string | null | undefined): DesktopArch | null {
	const ua = (userAgent ?? '').slice(0, 512).toLowerCase()
	if (
		ua.includes('arm64') ||
		ua.includes('aarch64') ||
		ua.includes('apple silicon')
	)
		return 'arm64'
	if (
		ua.includes('x86_64') ||
		ua.includes('amd64') ||
		ua.includes('win64') ||
		/\bx64\b/.test(ua)
	)
		return 'x64'
	// "Intel Mac OS X" is frozen in Mac browser UAs, so it is not a token.
	return null
}
