const { createHash } = require('node:crypto')
const { basename, dirname, isAbsolute, join } = require('node:path')
const { parsePackageAppLink } = require('./package-app-links.cjs')

const hostId = 'codes.kody.desktop'
const registrationTool =
	'/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
const markerName = 'kody-package-app.json'

function macHelperMarkerPath(executable) {
	const bundle = bundlePath(executable)
	return bundle && join(resources(bundle), markerName)
}

function bundlePath(executable) {
	const macOS = dirname(executable)
	const contents = dirname(macOS)
	const bundle = dirname(contents)
	return isAbsolute(bundle) &&
		macOS === join(bundle, 'Contents', 'MacOS') &&
		bundle.endsWith('.app')
		? bundle
		: null
}

function bundleInfo(bundle) {
	return join(bundle, 'Contents', 'Info.plist')
}

function resources(bundle) {
	return join(bundle, 'Contents', 'Resources')
}

async function plist(bundle, run) {
	return JSON.parse(
		await run('/usr/bin/plutil', [
			'-convert',
			'json',
			'-o',
			'-',
			bundleInfo(bundle),
		]),
	)
}

async function helperMarker(bundle, fs) {
	try {
		const marker = JSON.parse(
			await fs.readFile(join(resources(bundle), markerName), 'utf8'),
		)
		const link = parsePackageAppLink(marker?.link)
		if (
			link?.path === '/' &&
			typeof marker.host === 'string' &&
			isAbsolute(marker.host) &&
			marker.host.endsWith('.app') &&
			typeof marker.id === 'string' &&
			typeof marker.build === 'string' &&
			/^[a-f0-9]{64}$/.test(marker.build)
		)
			return marker
		throw new Error('Invalid package app bundle metadata.')
	} catch (error) {
		if (error.code === 'ENOENT') return null
		throw error
	}
}

async function macHostBuild(bundle, { fs, run }) {
	const info = await plist(bundle, run)
	if (info.CFBundleIdentifier !== hostId)
		throw new Error('The installed Kody app could not be found.')
	const executable = info.CFBundleExecutable
	if (typeof executable !== 'string' || basename(executable) !== executable)
		throw new Error('Invalid Kody bundle executable.')
	const [entry, manifest, binary] = await Promise.all([
		fs.readFile(join(resources(bundle), 'app', 'main.cjs')),
		fs.readFile(join(resources(bundle), 'app', 'package.json')),
		fs.readFile(join(bundle, 'Contents', 'MacOS', executable)),
	])
	return createHash('sha256')
		.update(
			JSON.stringify([info.CFBundleShortVersionString, info.CFBundleVersion]),
		)
		.update(entry)
		.update(manifest)
		.update(binary)
		.digest('hex')
}

async function ownsMacHelper(plan, io) {
	const marker = await helperMarker(plan.path, io.fs)
	return (
		marker?.id === plan.id &&
		marker.link === plan.link &&
		(await plist(plan.path, io.run)).CFBundleIdentifier === plan.id
	)
}

async function macHelperCurrent(plan, io) {
	try {
		const marker = await helperMarker(plan.path, io.fs)
		return (
			marker?.host === io.macHost &&
			(await ownsMacHelper(plan, io)) &&
			marker.build === (await macHostBuild(io.macHost, io))
		)
	} catch {
		return false
	}
}

async function preflightMacHelper(executable, io) {
	const bundle = bundlePath(executable)
	if (!bundle) return { mode: 'host' }
	const marker = await helperMarker(bundle, io.fs)
	if (!marker) return { mode: 'host' }
	const link = parsePackageAppLink(marker.link)
	if (
		marker.id !==
			`${hostId}.app.${link.owner}.${link.packageName}`
				.replace('@', '.')
				.replace(/[^a-zA-Z0-9.-]/g, '-') ||
		(await plist(bundle, io.run)).CFBundleIdentifier !== marker.id
	)
		throw new Error('The package app bundle identity is invalid.')
	const build = await macHostBuild(marker.host, io).catch(() => null)
	if (marker.build === build) return { mode: 'package-app', link, marker }
	await io.run('/usr/bin/open', ['-g', '-b', hostId, marker.link])
	return { mode: 'repair' }
}

async function cloneMacHelper(plan, previous, io) {
	const { fs, run, macHost, icon, tempPath } = io
	const build = await macHostBuild(macHost, io)
	await run('/bin/cp', ['-cR', macHost, plan.path])
	const info = await plist(plan.path, run)
	const assign = (key, type, value) =>
		run('/usr/bin/plutil', [
			Object.hasOwn(info, key) ? '-replace' : '-insert',
			key,
			type,
			value,
			bundleInfo(plan.path),
		])
	await assign('CFBundleIdentifier', '-string', plan.id)
	await assign('CFBundleDisplayName', '-string', plan.name)
	await assign('LSUIElement', '-bool', 'NO')
	for (const key of ['CFBundleURLTypes', 'NSUserActivityTypes']) {
		if (Object.hasOwn(info, key))
			await run('/usr/bin/plutil', ['-remove', key, bundleInfo(plan.path)])
	}
	const previousIcon = previous?.iconPath
	if (icon) {
		await fs.mkdir(dirname(tempPath), { recursive: true })
		await fs.writeFile(tempPath, icon)
		try {
			await run('/usr/bin/sips', [
				'-s',
				'format',
				'icns',
				tempPath,
				'--out',
				plan.iconPath,
			])
		} catch (error) {
			console.warn(`Kody could not convert the app icon: ${error.message}`)
		} finally {
			await fs.rm(tempPath, { force: true })
		}
	} else if (previousIcon) {
		await fs.copyFile(previousIcon, plan.iconPath).catch((error) => {
			if (error.code !== 'ENOENT') throw error
		})
	}
	if (
		await fs.stat(plan.iconPath).then(
			(stat) => stat.isFile(),
			() => false,
		)
	)
		await assign('CFBundleIconFile', '-string', 'AppIcon.icns')
	await Promise.all([
		fs.rm(join(resources(plan.path), 'app-update.yml'), { force: true }),
		fs.rm(join(plan.path, 'Contents', 'embedded.provisionprofile'), {
			force: true,
		}),
		fs.writeFile(
			join(resources(plan.path), markerName),
			JSON.stringify({ id: plan.id, link: plan.link, host: macHost, build }),
		),
	])
	const quarantine = await run('/usr/bin/xattr', ['-r', plan.path])
	if (
		quarantine
			.split('\n')
			.some((line) => /(?:^|: )com\.apple\.quarantine$/.test(line))
	)
		await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', plan.path])
	await run('/usr/bin/codesign', ['--force', '-s', '-', plan.path])
	await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', plan.path])
	if ((await macHostBuild(macHost, io)) !== build)
		throw new Error('Kody changed while preparing the package app. Try again.')
}

function registerMacHelper(path, run, remove = false) {
	return run(registrationTool, [remove ? '-u' : '-f', path])
}

module.exports = {
	bundlePath,
	cloneMacHelper,
	helperMarker,
	macHelperMarkerPath,
	macHelperCurrent,
	ownsMacHelper,
	preflightMacHelper,
	registerMacHelper,
}
