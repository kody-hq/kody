const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, mkdirSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { basename, join } = require('node:path')
const { test } = require('node:test')
const {
	linuxInstallerNames,
	releaseAssetNames,
	releaseNotes,
} = require('../scripts/release-plan.cjs')
const {
	assertAppleSiliconUpdates,
	publishRelease,
} = require('../scripts/release-publish.cjs')
const { appInstallerXml } = require('../scripts/win-appinstaller.cjs')

const repo = 'kody-hq/kody-desktop'
const version = '0.1.41'
const sourceSha = 'c'.repeat(40)
const notes = releaseNotes(sourceSha)

// electron-updater installs the feed path, the first file listed.
function feed(files) {
	return [
		`version: ${version}`,
		'files:',
		...files.flatMap(([name, body]) => [
			`  - url: ${name}`,
			`    sha512: ${createHash('sha512').update(body).digest('base64')}`,
			`    size: ${Buffer.byteLength(body)}`,
		]),
		`path: ${files[0][0]}`,
		"releaseDate: '2026-11-08T00:00:00.000Z'",
		'',
	].join('\n')
}

const appInstaller = (arch, packageVersion = version) =>
	appInstallerXml({
		name: 'KodyCodes.Kody',
		publisher: 'CN=Kody Desktop Sideload',
		version: packageVersion,
		arch,
	})

// Builds a full set of fake release files for every target; no secrets or network.
function buildAssets() {
	const contents = new Map()
	for (const name of releaseAssetNames(version))
		if (!name.endsWith('.yml')) contents.set(name, `bytes of ${name}`)
	for (const arch of ['arm64', 'x64']) {
		contents.set(`Kody-win-${arch}.appinstaller`, appInstaller(arch))
		contents.set(
			`latest-${arch}-mac.yml`,
			feed(
				['zip', 'dmg'].map((ext) => {
					const name = `Kody-${version}-mac-${arch}.${ext}`
					return [name, contents.get(name)]
				}),
			),
		)
		contents.set(
			`latest-${arch}-linux${arch === 'x64' ? '' : `-${arch}`}.yml`,
			feed(
				linuxInstallerNames(version, arch).map((name) => [
					name,
					contents.get(name),
				]),
			),
		)
	}
	return contents
}

function writeAssets(contents, names = [...contents.keys()]) {
	const root = mkdtempSync(join(tmpdir(), 'kody-publish-test-'))
	const dir = join(root, 'release-assets')
	mkdirSync(dir)
	for (const name of names) writeFileSync(join(dir, name), contents.get(name))
	return dir
}

// Mirrors GitHub: the REST release list leaves out drafts, GraphQL lists
// them, and uploads go to a release's upload_url.
function fakeGitHub({
	contents,
	draftAssets = [],
	latest = null,
	otherReleases = [],
}) {
	const state = {
		release: null,
		others: otherReleases,
		uploads: [],
		published: false,
		calls: [],
	}
	let nextId = 1
	const asset = (name) => ({
		id: nextId++,
		name,
		size: Buffer.byteLength(contents.get(name)),
		state: 'uploaded',
		digest: `sha256:${createHash('sha256').update(contents.get(name)).digest('hex')}`,
	})
	const draft = (id, assets = []) => ({
		id,
		tag_name: `v${version}`,
		draft: true,
		body: notes,
		upload_url: `https://uploads.github.com/repos/${repo}/releases/${id}/assets{?name,label}`,
		assets,
	})
	if (draftAssets.length) state.release = draft(7, draftAssets.map(asset))
	const all = () => [...(state.release ? [state.release] : []), ...state.others]
	const byId = (id) => all().find((release) => release.id === Number(id))
	const gh = (args, { toFile } = {}) => {
		state.calls.push(args.join(' '))
		const upload = args
			.find((arg) => arg.startsWith('https://uploads.github.com/'))
			?.match(/releases\/(\d+)\/assets\?name=(.+)$/)
		if (upload) {
			const target = byId(upload[1])
			const name = decodeURIComponent(upload[2])
			assert.equal(basename(args[args.indexOf('--input') + 1]), name)
			assert.ok(!target.assets.some((a) => a.name === name))
			state.uploads.push(name)
			target.assets.push(asset(name))
			return ''
		}
		if (args[1] === 'graphql')
			return JSON.stringify([
				{
					data: {
						repository: {
							releases: {
								nodes: all().map((release) => ({
									databaseId: release.id,
									isDraft: release.draft,
								})),
							},
						},
					},
				},
			])
		const path = args.find((arg) => arg.startsWith('repos/'))
		if (path === `repos/${repo}/releases/latest`) {
			if (state.published) return JSON.stringify(state.release)
			if (!latest) {
				const error = new Error('gh api failed')
				error.output = 'gh: Not Found (HTTP 404)'
				throw error
			}
			return JSON.stringify(latest)
		}
		if (path === `repos/${repo}/releases` && args.includes('POST')) {
			state.release = draft(7)
			return JSON.stringify(state.release)
		}
		if (path === `repos/${repo}/releases`)
			return JSON.stringify([all().filter((release) => !release.draft)])
		const assetPath = path?.match(/releases\/assets\/(\d+)$/)
		if (assetPath && args.includes('DELETE')) {
			for (const release of all())
				release.assets = release.assets.filter(
					(a) => a.id !== Number(assetPath[1]),
				)
			return ''
		}
		if (assetPath) {
			const found = all()
				.flatMap((release) => release.assets)
				.find((a) => a.id === Number(assetPath[1]))
			writeFileSync(toFile, contents.get(found.name))
			return ''
		}
		const other = path?.match(/releases\/(\d+)$/)
		if (other && args.includes('DELETE')) {
			state.others = state.others.filter((r) => r.id !== Number(other[1]))
			return ''
		}
		if (other && args.includes('PATCH')) {
			assert.equal(Number(other[1]), state.release.id)
			state.published = true
			state.release.draft = false
			return JSON.stringify(state.release)
		}
		if (other) return JSON.stringify(byId(other[1]))
		throw new Error(`unexpected gh ${args.join(' ')}`)
	}
	return { gh, state, draft }
}

const run = (assetsDir, gh) =>
	publishRelease({
		repo,
		version,
		sourceSha,
		assetsDir,
		gh,
		log: () => {},
		sleep: () => {},
	})

test('publishes a complete release as latest', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents })
	run(writeAssets(contents), github.gh)
	assert.equal(github.state.published, true)
	assert.equal(github.state.uploads.length, contents.size)
})

test('a failed target leaves a draft, names the missing target, and never publishes', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents })
	const x64Only = [...contents.keys()].filter((name) => !/arm64/.test(name))
	assert.throws(
		() => run(writeAssets(contents, x64Only), github.gh),
		(error) => {
			assert.equal(
				error.message,
				`Draft v${version} is missing mac arm64 (latest-arm64-mac.yml, SHA256SUMS-mac-arm64.txt, build-info-mac-arm64.json, Kody-${version}-mac-arm64.dmg, Kody-${version}-mac-arm64.dmg.blockmap, Kody-${version}-mac-arm64.zip, Kody-${version}-mac-arm64.zip.blockmap); win arm64 (SHA256SUMS-win-arm64.txt, build-info-win-arm64.json, Kody-${version}-win-arm64.msix, Kody-win-arm64.appinstaller); linux arm64 (latest-arm64-linux-arm64.yml, SHA256SUMS-linux-arm64.txt, build-info-linux-arm64.json, Kody-${version}-linux-arm64.AppImage, Kody-${version}-linux-arm64.deb); it stays a draft until a re-run uploads them.`,
			)
			return true
		},
	)
	assert.equal(github.state.published, false)
	assert.equal(github.state.release.draft, true)
	assert.ok(!github.state.calls.some((call) => call.includes('PATCH')))
})

test('a resumed draft uploads only what is missing and checks remote feeds', () => {
	const contents = buildAssets()
	const armNames = [...contents.keys()].filter((name) => /arm64/.test(name))
	const x64Names = [...contents.keys()].filter((name) => !/arm64/.test(name))
	const github = fakeGitHub({ contents, draftAssets: armNames })
	run(writeAssets(contents, x64Names), github.gh)
	assert.deepEqual(github.state.uploads.sort(), x64Names.sort())
	assert.equal(github.state.published, true)
	assert.ok(
		github.state.calls.some((call) => /releases\/assets\/\d+$/.test(call)),
	)
})

test('a re-run with every asset already on the draft re-uploads nothing', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents, draftAssets: [...contents.keys()] })
	run(writeAssets(contents), github.gh)
	assert.deepEqual(github.state.uploads, [])
	assert.equal(github.state.published, true)
})

test('a feed whose hash does not match its installer blocks publication', () => {
	const contents = buildAssets()
	contents.set(
		'latest-x64-mac.yml',
		contents.get('latest-x64-mac.yml').replace(/sha512: \S+/, 'sha512: wrong'),
	)
	const github = fakeGitHub({ contents })
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/sha512 for Kody-0\.1\.41-mac-x64\.zip/,
	)
	assert.equal(github.state.published, false)
})

test('an Apple Silicon feed that offers the Intel build blocks publication', () => {
	const contents = buildAssets()
	contents.set('latest-arm64-mac.yml', contents.get('latest-x64-mac.yml'))
	const github = fakeGitHub({ contents })
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/latest-arm64-mac\.yml lists Kody-0\.1\.41-mac-x64\.zip, which is not a mac arm64 build/,
	)
	assert.equal(github.state.published, false)
})

test('a release is never published without its Apple Silicon update files', () => {
	const names = releaseAssetNames(version)
	assert.doesNotThrow(() => assertAppleSiliconUpdates(names, version))
	assert.throws(
		() =>
			assertAppleSiliconUpdates(
				names.filter(
					(name) =>
						!name.includes('mac-arm64') && name !== 'latest-arm64-mac.yml',
				),
				version,
			),
		{
			message: `Release v${version} is missing its Apple Silicon update files: latest-arm64-mac.yml, Kody-${version}-mac-arm64.zip, Kody-${version}-mac-arm64.dmg`,
		},
	)
})

test('a release without its Windows packages stays a draft', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents })
	const macOnly = [...contents.keys()].filter((name) => !name.includes('win'))
	assert.throws(
		() => run(writeAssets(contents, macOnly), github.gh),
		/missing win x64 \(SHA256SUMS-win-x64\.txt, build-info-win-x64\.json, Kody-0\.1\.41-win-x64\.msix, Kody-win-x64\.appinstaller, Kody-win-signer\.cer\); win arm64 \(/,
	)
	assert.equal(github.state.published, false)
})

test('a release without its Linux installers stays a draft', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents })
	const withoutLinux = [...contents.keys()].filter(
		(name) => !name.includes('linux'),
	)
	assert.throws(
		() => run(writeAssets(contents, withoutLinux), github.gh),
		/missing linux x64 \(latest-x64-linux\.yml, SHA256SUMS-linux-x64\.txt, build-info-linux-x64\.json, Kody-0\.1\.41-linux-x86_64\.AppImage, Kody-0\.1\.41-linux-amd64\.deb\); linux arm64 \(/,
	)
	assert.equal(github.state.published, false)
})

test('an App Installer file for another version blocks publication', () => {
	const contents = buildAssets()
	contents.set('Kody-win-x64.appinstaller', appInstaller('x64', '0.1.40'))
	const github = fakeGitHub({ contents })
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/Kody-win-x64\.appinstaller is for 0\.1\.40\.0, not 0\.1\.41/,
	)
	assert.equal(github.state.published, false)
})

test('a published version is never replaced', () => {
	const contents = buildAssets()
	const github = fakeGitHub({ contents, draftAssets: [...contents.keys()] })
	github.state.release.draft = false
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/already published/,
	)
	assert.deepEqual(github.state.uploads, [])
})

test('an unexpected built file is rejected before upload', () => {
	const contents = buildAssets()
	contents.set('Kody-0.1.41-mac-arm64.pkg', 'stray')
	const github = fakeGitHub({ contents })
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/not part of this release plan/,
	)
	assert.deepEqual(github.state.uploads, [])
})

test('publishing deletes drafts below the published version and keeps the rest', () => {
	const contents = buildAssets()
	const draft = (id, tag) => ({ id, tag_name: tag, draft: true, assets: [] })
	const github = fakeGitHub({
		contents,
		otherReleases: [
			draft(20, 'v0.1.40'),
			draft(21, 'v0.0.99'),
			draft(22, 'v0.1.42'),
			{ id: 23, tag_name: 'v0.1.39', draft: false, assets: [] },
		],
	})
	run(writeAssets(contents), github.gh)
	assert.equal(github.state.published, true)
	assert.deepEqual(
		github.state.others.map((release) => release.tag_name),
		['v0.1.42', 'v0.1.39'],
	)
})

test('a release that does not publish deletes no drafts', () => {
	const contents = buildAssets()
	const github = fakeGitHub({
		contents,
		otherReleases: [{ id: 20, tag_name: 'v0.1.40', draft: true, assets: [] }],
	})
	const armOnly = [...contents.keys()].filter((name) => /arm64/.test(name))
	assert.throws(() => run(writeAssets(contents, armOnly), github.gh))
	assert.ok(!github.state.calls.some((call) => call.includes('DELETE')))
})

test('a leftover draft from a failed run is resumed on its own id, never duplicated', () => {
	const contents = buildAssets()
	const names = [...contents.keys()]
	const github = fakeGitHub({ contents, draftAssets: names.slice(0, 3) })
	const stale = github.state.release.assets[0]
	stale.digest = 'sha256:stale'
	run(writeAssets(contents), github.gh)
	assert.equal(github.state.published, true)
	assert.ok(
		!github.state.calls.some((call) =>
			call.startsWith(`api -X POST repos/${repo}/releases `),
		),
	)
	assert.deepEqual(
		github.state.uploads.sort(),
		[stale.name, ...names.slice(3)].sort(),
	)
	assert.ok(
		github.state.calls.includes(
			`api -X DELETE repos/${repo}/releases/assets/${stale.id}`,
		),
	)
	assert.equal(github.state.release.assets.length, contents.size)
})

test('a leftover draft from another source stops before any upload', () => {
	const contents = buildAssets()
	const github = fakeGitHub({
		contents,
		draftAssets: ['SHA256SUMS-mac-x64.txt'],
	})
	github.state.release.body = releaseNotes('d'.repeat(40))
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/Draft source or platforms differ/,
	)
	assert.deepEqual(github.state.uploads, [])
	assert.ok(!github.state.calls.some((call) => call.includes('POST')))
})

test('two drafts for one version stop before any upload', () => {
	const contents = buildAssets()
	const github = fakeGitHub({
		contents,
		draftAssets: ['SHA256SUMS-mac-x64.txt'],
	})
	github.state.others = [github.draft(8)]
	assert.throws(
		() => run(writeAssets(contents), github.gh),
		/Found 2 releases for v0\.1\.41 \(7, 8\)/,
	)
	assert.deepEqual(github.state.uploads, [])
})
