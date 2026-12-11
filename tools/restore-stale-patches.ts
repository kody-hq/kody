import { execFile, type ExecFileException } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { extract } from 'tar'
import { isExecutedDirectly } from './node-runtime.ts'

const exec = promisify(execFile)

type LockedPackage = { version?: string; resolved?: string; integrity?: string }
type Pack = (resolved: string, destination: string) => Promise<string>

async function packFromNpm(resolved: string, destination: string) {
	const npm = process.env.npm_execpath
	if (!npm) throw new Error('Run this recovery through npm install.')
	const { stdout } = await exec(process.execPath, [
		npm,
		'pack',
		'--json',
		'--ignore-scripts',
		'--prefer-offline',
		'--pack-destination',
		destination,
		resolved,
	])
	const [archive] = JSON.parse(stdout) as Array<{ filename: string }>
	if (!archive?.filename) throw new Error('npm pack did not return a tarball.')
	return path.join(destination, archive.filename)
}

async function canApply(cwd: string, patch: string, reverse: boolean) {
	try {
		await exec(
			'git',
			['apply', '--check', ...(reverse ? ['--reverse'] : []), patch],
			{
				cwd,
			},
		)
		return true
	} catch (error) {
		if ((error as ExecFileException).code === 1) return false
		throw error
	}
}

async function restorePackage(
	directory: string,
	name: string,
	locked: LockedPackage,
	pack: Pack,
) {
	if (!locked.resolved || !locked.integrity) {
		throw new Error(`No locked tarball and integrity for ${name}.`)
	}
	const staging = await mkdtemp(
		path.join(path.dirname(directory), '.kody-patch-'),
	)
	const pristine = path.join(staging, 'pristine')
	const backup = path.join(staging, 'backup')
	try {
		const archive = await pack(locked.resolved, staging)
		const digest = createHash('sha512')
			.update(await readFile(archive))
			.digest('base64')
		if (`sha512-${digest}` !== locked.integrity) {
			throw new Error(`Locked tarball integrity mismatch for ${name}.`)
		}
		await mkdir(pristine)
		await extract({ file: archive, cwd: pristine, strip: 1, strict: true })
		const manifest = JSON.parse(
			await readFile(path.join(pristine, 'package.json'), 'utf8'),
		) as {
			name: string
			version: string
		}
		if (manifest.name !== name || manifest.version !== locked.version) {
			throw new Error(
				`Locked tarball does not contain ${name}@${locked.version}.`,
			)
		}

		await rename(directory, backup)
		try {
			await rename(pristine, directory)
			const nested = path.join(backup, 'node_modules')
			if (existsSync(nested))
				await rename(nested, path.join(directory, 'node_modules'))
		} catch (error) {
			if (existsSync(directory)) await rename(directory, pristine)
			await rename(backup, directory)
			throw error
		}
		await rm(backup, { recursive: true, force: true })
	} finally {
		if (!existsSync(backup)) await rm(staging, { recursive: true, force: true })
	}
}

export async function restoreStalePatches(
	cwd: string,
	pack: Pack = packFromNpm,
) {
	const patches = await readdir(path.join(cwd, 'patches'))
	const lock = JSON.parse(
		await readFile(path.join(cwd, 'package-lock.json'), 'utf8'),
	) as {
		packages: Record<string, LockedPackage>
	}
	for (const patch of patches
		.filter((name) => name.endsWith('.patch'))
		.sort()) {
		const patchPath = path.join(cwd, 'patches', patch)
		if (
			(await canApply(cwd, patchPath, true)) ||
			(await canApply(cwd, patchPath, false))
		) {
			continue
		}
		const [, scope, packageName, patchVersion] =
			/^(?:(@[^+]+)\+)?([^+]+)\+([^+]+)\.patch$/.exec(patch) ?? []
		if (!packageName || !patchVersion)
			throw new Error(`Cannot restore unsupported patch target: ${patch}`)
		const name = scope ? `${scope}/${packageName}` : packageName
		const installPath = `node_modules/${name}`
		const locked = lock.packages[installPath]
		const directory = path.join(cwd, installPath)
		const installed = JSON.parse(
			await readFile(path.join(directory, 'package.json'), 'utf8'),
		) as {
			version: string
		}
		if (
			locked?.version !== patchVersion ||
			installed.version !== patchVersion
		) {
			throw new Error(
				`Installed and locked versions must match ${patch} before recovery.`,
			)
		}
		console.log(`Restoring ${name}@${patchVersion} before applying its patch.`)
		await restorePackage(directory, name, locked, pack)
	}
}

if (isExecutedDirectly(import.meta.url))
	await restoreStalePatches(process.cwd())
