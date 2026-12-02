import { afterEach, expect, test, vi } from 'vitest'
import {
	desktopAssetDownloadUrl,
	desktopInstallerAsset,
	defaultDesktopArch,
	desktopArchFromClientHints,
	desktopDownloadChoice,
	desktopDownloadHref,
	explicitDesktopDownloadTarget,
	resolveDesktopArch,
	versionFromDesktopLatestLocation,
	versionFromDesktopReleaseTag,
} from './desktop-download.ts'
import { createDesktopDownloadHandler } from './handlers/desktop-download.ts'

const latestReleasesPage =
	'https://github.com/kody-hq/kody-desktop/releases/latest'
const macArmDmgUrl =
	'https://github.com/kody-hq/kody-desktop/releases/download/v0.1.26/Kody-0.1.26-mac-arm64.dmg'

afterEach(() => {
	vi.unstubAllGlobals()
})

const safariMac =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
const chromeWindows =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0'

test('both overrides name a build; either alone does not', () => {
	expect(
		explicitDesktopDownloadTarget({ platform: 'macos', arch: 'aarch64' }),
	).toEqual({ platform: 'mac', arch: 'arm64' })
	expect(
		explicitDesktopDownloadTarget({ platform: 'windows', arch: 'amd64' }),
	).toEqual({ platform: 'win', arch: 'x64' })
	expect(explicitDesktopDownloadTarget({ platform: 'mac' })).toBeNull()
	expect(explicitDesktopDownloadTarget({ arch: 'x64' })).toBeNull()
	expect(
		explicitDesktopDownloadTarget({ platform: 'ios', arch: 'arm64' }),
	).toBeNull()
})

test('an unhinted Mac defaults to Apple Silicon; overrides and hints win', () => {
	const mac = desktopDownloadChoice({ userAgent: safariMac })
	expect(mac).toEqual({ platform: 'mac', arch: null, agentArch: null })
	const platform = 'mac' as const
	expect(resolveDesktopArch({ ...mac, platform }, null)).toBe('arm64')
	expect(resolveDesktopArch({ ...mac, platform }, 'x64')).toBe('x64')
	const forcedIntel = desktopDownloadChoice({
		userAgent: safariMac,
		arch: 'intel',
	})
	expect(resolveDesktopArch({ ...forcedIntel, platform }, 'arm64')).toBe('x64')
	expect(
		desktopDownloadChoice({ userAgent: chromeWindows, platform: 'linux' })
			.platform,
	).toBe('linux')
	expect(defaultDesktopArch('win')).toBe('x64')
	expect(defaultDesktopArch('linux')).toBe('x64')
})

test('Windows and Linux agents keep their platform; a hint beats the frozen agent arch', () => {
	const windows = desktopDownloadChoice({ userAgent: chromeWindows })
	expect(windows).toEqual({ platform: 'win', arch: null, agentArch: 'x64' })
	const platform = 'win' as const
	expect(resolveDesktopArch({ ...windows, platform }, null)).toBe('x64')
	expect(resolveDesktopArch({ ...windows, platform }, 'arm64')).toBe('arm64')
	expect(
		desktopDownloadChoice({
			userAgent:
				'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 Chrome/120.0.0.0',
		}),
	).toEqual({ platform: 'linux', arch: null, agentArch: 'arm64' })
	expect(
		desktopDownloadChoice({
			userAgent:
				'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile',
		}).platform,
	).toBeNull()
	expect(desktopDownloadChoice({ userAgent: null }).platform).toBeNull()
})

test('client hints map 64-bit Arm and x86 only', () => {
	expect(
		desktopArchFromClientHints({ architecture: 'arm', bitness: '64' }),
	).toBe('arm64')
	expect(
		desktopArchFromClientHints({ architecture: 'x86', bitness: '64' }),
	).toBe('x64')
	expect(
		desktopArchFromClientHints({ architecture: 'x86', bitness: '32' }),
	).toBeNull()
	expect(
		desktopArchFromClientHints({ architecture: '', bitness: '' }),
	).toBeNull()
	expect(desktopDownloadHref({ platform: 'mac', arch: 'x64' })).toBe(
		'/download?platform=mac&arch=x64',
	)
})

test('reads the latest tag from the releases page redirect', () => {
	expect(versionFromDesktopReleaseTag('v0.1.26')).toBe('0.1.26')
	expect(versionFromDesktopReleaseTag('desktop-demo')).toBeNull()
	expect(
		versionFromDesktopLatestLocation(
			'https://github.com/kody-hq/kody-desktop/releases/tag/v0.1.26',
		),
	).toBe('0.1.26')
	expect(
		versionFromDesktopLatestLocation(
			'/kody-hq/kody-desktop/releases/tag/v0.1.26',
		),
	).toBe('0.1.26')
	expect(
		versionFromDesktopLatestLocation(
			'https://github.com/kody-hq/kody-desktop/releases',
		),
	).toBeNull()
	expect(versionFromDesktopLatestLocation(null)).toBeNull()
})

test('Mac downloads the arch-specific DMG', () => {
	expect(
		desktopInstallerAsset('0.1.26', { platform: 'mac', arch: 'arm64' }),
	).toEqual({
		version: '0.1.26',
		assetName: 'Kody-0.1.26-mac-arm64.dmg',
	})
	expect(
		desktopAssetDownloadUrl({
			version: '0.1.26',
			assetName: 'Kody-0.1.26-mac-arm64.dmg',
		}),
	).toBe(macArmDmgUrl)
})

test('Windows downloads the App Installer file that keeps the MSIX updated', () => {
	expect(
		desktopInstallerAsset('0.1.74', { platform: 'win', arch: 'arm64' }),
	).toEqual({ version: '0.1.74', assetName: 'Kody-win-arm64.appinstaller' })
})

test('Linux downloads the AppImage for its architecture', async () => {
	expect(
		desktopInstallerAsset('0.1.83', { platform: 'linux', arch: 'arm64' }),
	).toEqual({
		version: '0.1.83',
		assetName: 'Kody-0.1.83-linux-arm64.AppImage',
	})
	const handler = createDesktopDownloadHandler({
		fetchLatestVersion: async () => '0.1.83',
	})
	const response = await handler({
		request: new Request('https://kody.codes/download?platform=linux&arch=x64'),
	})
	expect(response?.status).toBe(302)
	expect(response?.headers.get('Location')).toBe(
		'https://github.com/kody-hq/kody-desktop/releases/download/v0.1.83/Kody-0.1.83-linux-x86_64.AppImage',
	)
})

test('resolves the installer while the GitHub REST API is rate limited', async () => {
	const fetchMock = vi.fn(
		async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input)
			if (url.startsWith('https://api.github.com/')) {
				return new Response('rate limited', { status: 403 })
			}
			expect(url).toBe(latestReleasesPage)
			expect(init?.redirect).toBe('manual')
			return new Response(null, {
				status: 302,
				headers: {
					Location:
						'https://github.com/kody-hq/kody-desktop/releases/tag/v0.1.83',
				},
			})
		},
	)
	vi.stubGlobal('fetch', fetchMock)
	const response = await createDesktopDownloadHandler()({
		request: new Request('https://kody.codes/download?platform=linux&arch=x64'),
	})
	expect(response?.headers.get('Location')).toBe(
		'https://github.com/kody-hq/kody-desktop/releases/download/v0.1.83/Kody-0.1.83-linux-x86_64.AppImage',
	)
	expect(fetchMock).toHaveBeenCalledTimes(1)
})

test('download handler redirects an explicit build and leaves the rest to the page', async () => {
	const handler = createDesktopDownloadHandler({
		fetchLatestVersion: async () => '0.1.26',
	})

	const asset = await handler({
		request: new Request('https://kody.codes/download?platform=mac&arch=arm64'),
	})
	expect(asset?.status).toBe(302)
	expect(asset?.headers.get('Location')).toBe(macArmDmgUrl)
	expect(asset?.headers.get('Cache-Control')).toBe('private, max-age=300')
	expect(asset?.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')

	const page = await handler({
		request: new Request('https://kody.codes/download?page=1'),
	})
	expect(page?.headers.get('Location')).toBe(latestReleasesPage)
	expect(page?.headers.get('Cache-Control')).toBe('private, no-store')

	for (const search of [
		'',
		'?platform=mac',
		'?arch=x64',
		'?platform=ios&arch=arm64',
	])
		expect(
			await handler({
				request: new Request(`https://kody.codes/download${search}`, {
					headers: { 'user-agent': safariMac },
				}),
			}),
		).toBeNull()
	const intel = await handler({
		request: new Request('https://kody.codes/download?os=darwin&arch=intel'),
	})
	expect(intel?.headers.get('Location')).toBe(
		'https://github.com/kody-hq/kody-desktop/releases/download/v0.1.26/Kody-0.1.26-mac-x64.dmg',
	)

	const unresolved = createDesktopDownloadHandler({
		fetchLatestVersion: async () => {
			throw new Error('network down')
		},
	})
	const missing = await unresolved({
		request: new Request('https://kody.codes/download?platform=win&arch=x64'),
	})
	expect(missing?.headers.get('Location')).toBe(latestReleasesPage)
	expect(missing?.headers.get('Cache-Control')).toBe('private, no-store')
})
