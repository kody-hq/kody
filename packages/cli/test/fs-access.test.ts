import assert from 'node:assert/strict'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	allowLocalPath,
	credentialDenylist,
	effectiveFs,
	readLocalPolicy,
	removeLocalPath,
	resolveHostPath,
	folderCapabilityNames,
} from '../src/execution-context/fs-access.js'
import { runExecutionContextCommand } from '../src/execution-context/commands.js'
import { handleHostFsRequest } from '../src/execution-context/host-fs-bridge.js'

function sandbox() {
	// .native expands Windows 8.3 names (RUNNER~1) like the code under test.
	const root = realpathSync.native(
		mkdtempSync(join(tmpdir(), 'kody-fs-access-')),
	)
	const dir = (name: string) => {
		const path = join(root, name)
		mkdirSync(path, { recursive: true })
		return path
	}
	return { root, dir }
}

test('a folder is mounted only when both the grant and the local policy allow it', async () => {
	const { dir } = sandbox()
	const desktop = dir('Desktop')
	const docs = dir('Documents')
	const effective = await effectiveFs(
		[
			{ path: desktop, mode: 'rw' },
			{ path: docs, mode: 'rw' },
		],
		[{ path: desktop, mode: 'rw' }],
	)
	assert.deepEqual(effective.mounts, [
		{ path: desktop, mode: 'rw', name: 'desktop' },
	])
	assert.deepEqual(effective.refused, [
		{
			path: docs,
			layer: 'local_policy',
			reason: "this machine's local policy does not allow it",
		},
	])
	assert.deepEqual(
		(await effectiveFs([], [{ path: desktop, mode: 'rw' }])).mounts,
		[],
	)
	assert.deepEqual(
		(await effectiveFs([{ path: desktop, mode: 'rw' }], [])).mounts,
		[],
	)
})

test('the narrower mode wins and the overlap is the more specific folder', async () => {
	const { dir } = sandbox()
	const home = dir('home')
	const desktop = dir('home/Desktop')
	assert.deepEqual(
		(
			await effectiveFs(
				[{ path: desktop, mode: 'rw' }],
				[{ path: home, mode: 'ro' }],
			)
		).mounts,
		[{ path: desktop, mode: 'ro', name: 'home' }],
	)
	assert.deepEqual(
		(
			await effectiveFs(
				[{ path: home, mode: 'ro' }],
				[{ path: desktop, mode: 'rw' }],
			)
		).mounts,
		[{ path: desktop, mode: 'ro', name: 'desktop' }],
	)
	assert.deepEqual(
		(
			await effectiveFs(
				[{ path: home, mode: 'rw' }],
				[{ path: home, mode: 'rw' }],
			)
		).mounts,
		[{ path: home, mode: 'rw', name: 'home' }],
	)
})

test('each allowed folder has a name for Kody that no later folder or reordering can take over', async () => {
	const first = { path: '/volume1/docker/kody-runner', mode: 'rw' as const }
	assert.deepEqual(folderCapabilityNames([first]), ['kody-runner'])
	const rules = [
		first,
		{ path: '/backup/Kody Runner', mode: 'ro' as const },
		{ path: '/', mode: 'ro' as const },
		{ path: '/srv/.config', mode: 'ro' as const },
		{ path: '/srv/saved', mode: 'ro' as const, name: 'kept' },
	]
	const names = folderCapabilityNames(rules)
	assert.match(names[0]!, /^kody-runner-[0-9a-f]{8}$/)
	assert.match(names[1]!, /^kody-runner-[0-9a-f]{8}$/)
	assert.deepEqual(names.slice(2), ['folder', 'config', 'kept'])
	assert.equal(new Set(names).size, names.length)
	for (const name of names) assert.match(name, /^[a-z0-9][a-z0-9_-]{0,62}$/)
	// The same folders in another order keep the same names.
	assert.deepEqual(
		folderCapabilityNames([...rules].reverse()),
		[...names].reverse(),
	)

	// A folder whose own name is another folder's hashed name still gets a
	// name of its own.
	const hashed = folderCapabilityNames([
		{ path: '/a/project', mode: 'ro' },
		{ path: '/b/project', mode: 'ro' },
	])[0]!
	for (const clash of [
		{ path: `/c/${hashed}`, mode: 'ro' as const },
		{ path: '/c/other', mode: 'ro' as const, name: hashed },
	]) {
		const clashing = [
			clash,
			{ path: '/a/project', mode: 'ro' as const },
			{ path: '/b/project', mode: 'ro' as const },
		]
		const unique = folderCapabilityNames(clashing)
		assert.equal(new Set(unique).size, 3)
		for (const name of unique) assert.match(name, /^[a-z0-9][a-z0-9_-]{0,62}$/)
		assert.deepEqual(
			folderCapabilityNames([...clashing].reverse()),
			[...unique].reverse(),
		)
	}

	// `policy allow` saves names, so a same-named folder that sorts first
	// gets its own name instead of the existing folder's.
	const { root, dir } = sandbox()
	const policyPath = join(root, 'config', 'execution-context-policy.json')
	const existing = dir('z/project')
	const later = dir('a/project')
	await allowLocalPath({ path: existing, mode: 'rw', policyPath })
	const { added } = await allowLocalPath({
		path: later,
		mode: 'ro',
		policyPath,
	})
	assert.match(added.name, /^project-[0-9a-f]{8}$/)
	const saved = (await readLocalPolicy(policyPath)).fs
	assert.deepEqual(
		saved.map((rule) => [rule.path, rule.name]),
		[
			[later, added.name],
			[existing, 'project'],
		],
	)
	assert.deepEqual(folderCapabilityNames(saved), [added.name, 'project'])
	// Allowing a folder again (another mode) keeps its name.
	await allowLocalPath({ path: later, mode: 'rw', policyPath })
	assert.deepEqual(
		folderCapabilityNames((await readLocalPolicy(policyPath)).fs),
		[added.name, 'project'],
	)
})

test('a write that moves or removes a folder asks for every allowed folder inside it', async () => {
	const { dir } = sandbox()
	const outer = dir('outer')
	const inner = dir('outer/mid/inner')
	const rules = [
		{ path: outer, mode: 'rw' as const },
		{ path: inner, mode: 'rw' as const },
	]
	const asked: Array<string> = []
	const effective = {
		...(await effectiveFs(rules, rules)),
		authorize: async (mount: { name: string }) => {
			asked.push(mount.name)
			if (mount.name === 'inner') throw new Error('inner is refused')
		},
	}
	await assert.rejects(
		resolveHostPath(effective, join(outer, 'mid'), 'write', {
			followFinal: false,
		}),
		/inner is refused/,
	)
	assert.deepEqual(asked, ['outer', 'inner'])
	asked.length = 0
	await resolveHostPath(effective, join(outer, 'mid'), 'read')
	await resolveHostPath(effective, join(outer, 'other.txt'), 'write')
	assert.deepEqual(asked, ['outer', 'outer'])
})

test('a machine cannot allow more folders and definitions than Kody accepts in one report', async () => {
	const { root, dir } = sandbox()
	const policyPath = join(root, 'config', 'execution-context-policy.json')
	dir('config')
	writeFileSync(
		policyPath,
		JSON.stringify({
			version: 1,
			fs: Array.from({ length: 100 }, (_, index) => ({
				path: join(root, `f${index}`),
				mode: 'ro',
			})),
		}),
	)
	await assert.rejects(
		allowLocalPath({ path: dir('one-more'), mode: 'ro', policyPath }),
		/at most 100 host folders, named commands and local network destinations together/,
	)
	assert.equal((await readLocalPolicy(policyPath)).fs.length, 100)
})

test('prefix tricks, .. segments, and symlinks cannot escape a mount', async () => {
	const { root, dir } = sandbox()
	const desktop = dir('Desktop')
	const evil = dir('Desktop-evil')
	const secret = dir('secret')
	writeFileSync(join(secret, 'key.txt'), 'nope')
	symlinkSync(secret, join(desktop, 'link'))
	symlinkSync(secret, join(root, 'granted-link'))
	const effective = await effectiveFs(
		[
			{ path: desktop, mode: 'rw' },
			{ path: join(root, 'granted-link'), mode: 'rw' },
			{ path: `${desktop}/../secret`, mode: 'rw' },
		],
		[{ path: desktop, mode: 'rw' }],
	)
	assert.deepEqual(effective.mounts, [
		{ path: desktop, mode: 'rw', name: 'desktop' },
	])
	assert.deepEqual(
		effective.refused.map((refusal) => refusal.layer),
		['local_policy', 'server_grant'],
	)
	await assert.rejects(
		resolveHostPath(effective, join(evil, 'a.txt'), 'write'),
		{
			code: 'EACCES',
			message: /outside this execution context's server grant/,
		},
	)
	await assert.rejects(
		resolveHostPath(effective, `${desktop}/../secret/key.txt`, 'read'),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		resolveHostPath(effective, join(desktop, 'link', 'key.txt'), 'read'),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		resolveHostPath(effective, join(root, 'granted-link', 'key.txt'), 'read'),
		{ code: 'EACCES', message: /local policy does not allow it/ },
	)
	symlinkSync(join(secret, 'planted.txt'), join(desktop, 'dangling'))
	await assert.rejects(
		resolveHostPath(effective, join(desktop, 'dangling'), 'write'),
		{ code: 'EACCES' },
	)
	assert.equal(
		await resolveHostPath(effective, join(desktop, 'new', 'a.txt'), 'write'),
		join(desktop, 'new', 'a.txt'),
	)
	await assert.rejects(resolveHostPath(effective, 'Desktop/a.txt', 'read'), {
		code: 'EINVAL',
	})
})

test('ro mounts refuse writes and mount roots cannot be removed', async () => {
	const { dir } = sandbox()
	const desktop = dir('Desktop')
	const ro = await effectiveFs(
		[{ path: desktop, mode: 'rw' }],
		[{ path: desktop, mode: 'ro' }],
	)
	await assert.rejects(resolveHostPath(ro, join(desktop, 'a.txt'), 'write'), {
		code: 'EROFS',
		message: /read-only/,
	})
	assert.equal(
		await resolveHostPath(ro, join(desktop, 'a.txt'), 'read'),
		join(desktop, 'a.txt'),
	)
	const rw = await effectiveFs(
		[{ path: desktop, mode: 'rw' }],
		[{ path: desktop, mode: 'rw' }],
	)
	await assert.rejects(
		resolveHostPath(rw, desktop, 'write', { followFinal: false }),
		{ code: 'EACCES', message: /root of a host folder mount/ },
	)
})

test('the local policy file is absent until allowed, stores canonical paths, and validates its shape', async () => {
	const { root, dir } = sandbox()
	const policyPath = join(root, 'config', 'execution-context-policy.json')
	assert.deepEqual(await readLocalPolicy(policyPath), { version: 1, fs: [] })
	const desktop = dir('Desktop')
	symlinkSync(desktop, join(root, 'desk'))
	await allowLocalPath({ path: join(root, 'desk'), mode: 'rw', policyPath })
	await allowLocalPath({ path: desktop, mode: 'ro', policyPath })
	assert.deepEqual(await readLocalPolicy(policyPath), {
		version: 1,
		fs: [{ path: desktop, mode: 'ro', name: 'desktop' }],
	})
	await assert.rejects(
		allowLocalPath({ path: `${desktop}/../x`, mode: 'ro', policyPath }),
		/"\." or "\.\."/,
	)
	await assert.rejects(
		allowLocalPath({ path: join(root, 'missing'), mode: 'ro', policyPath }),
		/does not exist/,
	)
	assert.equal(
		(await removeLocalPath({ path: desktop, policyPath })).removed,
		true,
	)
	assert.deepEqual(await readLocalPolicy(policyPath), { version: 1, fs: [] })
	writeFileSync(
		policyPath,
		'{"version":1,"fs":[{"path":"relative","mode":"rw"}]}',
	)
	await assert.rejects(readLocalPolicy(policyPath), /must look like/)
})

test('kody context policy show, allow, and remove edit the file under the CLI config dir', async () => {
	const { root, dir } = sandbox()
	const desktop = dir('Desktop')
	const previous = process.env.XDG_CONFIG_HOME
	const previousHome = process.env.HOME
	const previousAppData = process.env.APPDATA
	process.env.XDG_CONFIG_HOME = join(root, 'xdg')
	process.env.HOME = join(root, 'home')
	process.env.APPDATA = join(root, 'appdata')
	try {
		const run = async (positionals: Array<string>, values = {}) => {
			let text = ''
			const code = await runExecutionContextCommand({
				command: 'context',
				positionals: ['policy', ...positionals],
				values,
				apiUrl: 'https://api.kody.test',
				token: async () => 'unused',
				clientVersion: '0.0.0',
				write: (chunk) => {
					text += chunk
				},
			})
			assert.equal(code, 0)
			return text
		}
		assert.match(await run(['show']), /No host folders are allowed/)
		assert.match(
			await run(['allow', desktop], { mode: 'rw' }),
			/Allowed .*Desktop \(rw\)/,
		)
		const policyFile = join(
			root,
			'xdg',
			'kody',
			'execution-context-policy.json',
		)
		if (process.platform === 'linux') {
			assert.deepEqual(JSON.parse(readFileSync(policyFile, 'utf8')).fs, [
				{ path: desktop, mode: 'rw', name: 'desktop' },
			])
		}
		assert.deepEqual(JSON.parse(await run(['show'], { json: true })).fs, [
			{ path: desktop, mode: 'rw', name: 'desktop' },
		])
		await assert.rejects(
			run(['allow', desktop], { mode: 'write' }),
			/--mode must be ro/,
		)
		assert.match(await run(['remove', desktop]), /Removed/)
	} finally {
		for (const [key, value] of [
			['XDG_CONFIG_HOME', previous],
			['HOME', previousHome],
			['APPDATA', previousAppData],
		] as const) {
			if (value === undefined) delete process.env[key]
			else process.env[key] = value
		}
	}
})

test('renames cannot swap an escaping symlink in between a path check and its read', async () => {
	const { dir } = sandbox()
	const mount = dir('mount')
	const outside = dir('outside')
	writeFileSync(join(outside, 'x'), 'SECRET')
	mkdirSync(join(mount, 'd'))
	writeFileSync(join(mount, 'd', 'x'), 'inside')
	symlinkSync(outside, join(mount, 'link'))
	const effective = await effectiveFs(
		[{ path: mount, mode: 'rw' }],
		[{ path: mount, mode: 'rw' }],
	)
	const rename = (from: string, to: string) =>
		handleHostFsRequest(effective, {
			op: 'rename',
			path: join(mount, from),
			dest: join(mount, to),
		})
	let swapping = true
	const leaks: Array<string> = []
	const reader = async () => {
		while (swapping) {
			const data = await handleHostFsRequest(effective, {
				op: 'readFile',
				path: join(mount, 'd', 'x'),
			}).catch(() => null)
			if (typeof data === 'string') {
				const text = Buffer.from(data, 'base64').toString()
				if (text !== 'inside') leaks.push(text)
			}
		}
	}
	const readers = Array.from({ length: 4 }, reader)
	for (let round = 0; round < 300; round += 1) {
		await rename('d', 'd2')
		await rename('link', 'd')
		await rename('d', 'link')
		await rename('d2', 'd')
	}
	swapping = false
	await Promise.all(readers)
	assert.deepEqual(leaks, [])
})

test('credential folders are never mounted and stay closed inside a mounted folder', async () => {
	const { dir } = sandbox()
	const home = dir('home')
	const ssh = dir('home/.ssh')
	const config = dir('home/.config/kody')
	writeFileSync(join(ssh, 'id_ed25519'), 'secret')
	writeFileSync(join(home, 'notes.txt'), 'hello')
	const denylist = [ssh, config, join(home, '.npmrc')]
	const effective = await effectiveFs(
		[
			{ path: home, mode: 'rw' },
			{ path: ssh, mode: 'ro' },
		],
		[{ path: home, mode: 'rw' }],
		denylist,
	)
	assert.deepEqual(effective.mounts, [{ path: home, mode: 'rw', name: 'home' }])
	assert.deepEqual(
		effective.refused.map((entry) => [entry.path, entry.layer]),
		[[ssh, 'credential_denylist']],
	)
	assert.equal(
		await resolveHostPath(effective, join(home, 'notes.txt'), 'read'),
		join(home, 'notes.txt'),
	)
	for (const path of [
		join(ssh, 'id_ed25519'),
		join(config, 'credentials-kody.codes.json'),
		join(home, '.npmrc'),
	]) {
		await assert.rejects(
			resolveHostPath(effective, path, 'read'),
			/holds credentials/,
		)
	}
	// A symlink inside the mount cannot reach a denied folder either.
	symlinkSync(ssh, join(home, 'keys'))
	await assert.rejects(
		resolveHostPath(effective, join(home, 'keys', 'id_ed25519'), 'read'),
		/holds credentials/,
	)
})

test('the default denylist covers the Kody CLI dir, SSH, git, cloud and package-manager credentials', () => {
	const home = process.platform === 'win32' ? 'C:\\Users\\k' : '/home/k'
	const list = credentialDenylist(home, 'linux', {})
	for (const suffix of [
		'.ssh',
		'.gnupg',
		'.git-credentials',
		'.aws',
		'.npmrc',
		'.docker',
		'keyrings',
	]) {
		assert.ok(
			list.some((path) => path.includes(suffix)),
			`denylist covers ${suffix}`,
		)
	}
	assert.ok(list.some((path) => path.endsWith('kody')))
})

test('renaming or removing an ancestor of a denied path is refused while ordinary writes still work', async () => {
	const { dir } = sandbox()
	const home = dir('home')
	const ghDir = dir('home/.config/gh')
	const hostsFile = join(ghDir, 'hosts.yml')
	writeFileSync(hostsFile, 'token')
	const workDir = dir('home/work')
	const subDir = dir('home/work/sub')
	writeFileSync(join(workDir, 'note.txt'), 'hello')
	writeFileSync(join(subDir, 'file.txt'), 'nested')
	const denylist = credentialDenylist(home, 'linux', {})
	const effective = await effectiveFs(
		[{ path: home, mode: 'rw' }],
		[{ path: home, mode: 'rw' }],
		denylist,
	)
	const configDir = join(home, '.config')
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rename',
			path: configDir,
			dest: join(home, 'moved'),
		}),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rename',
			path: workDir,
			dest: configDir,
		}),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'copyFile',
			path: join(workDir, 'note.txt'),
			dest: configDir,
		}),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rm',
			path: configDir,
			recursive: true,
			force: true,
		}),
		{ code: 'EACCES' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rmdir',
			path: configDir,
		}),
		{ code: 'EACCES' },
	)
	assert.equal(existsSync(hostsFile), true)

	// mkdir with allowMountRoot and normal writes/renames/rm still work.
	await handleHostFsRequest(effective, {
		op: 'mkdir',
		path: configDir,
		recursive: true,
	})
	const appDir = join(configDir, 'app')
	await handleHostFsRequest(effective, {
		op: 'mkdir',
		path: appDir,
		recursive: true,
	})
	const settingsFile = join(appDir, 'settings.json')
	await handleHostFsRequest(effective, {
		op: 'writeFile',
		path: settingsFile,
		data: Buffer.from('{}').toString('base64'),
	})
	assert.equal(readFileSync(settingsFile, 'utf8'), '{}')
	await handleHostFsRequest(effective, {
		op: 'rename',
		path: join(workDir, 'note.txt'),
		dest: join(workDir, 'renamed.txt'),
	})
	assert.equal(readFileSync(join(workDir, 'renamed.txt'), 'utf8'), 'hello')
	await handleHostFsRequest(effective, {
		op: 'rm',
		path: subDir,
		recursive: true,
	})
	assert.equal(existsSync(subDir), false)
})

test('renaming or removing an ancestor of a nested read-only mount is refused with EROFS', async () => {
	const { dir } = sandbox()
	const home = dir('home')
	const parent = dir('home/a')
	const roDir = dir('home/a/ro')
	const roFile = join(roDir, 'f.txt')
	writeFileSync(roFile, 'readonly')
	const otherDir = dir('home/other')
	const otherFile = join(otherDir, 'src.txt')
	writeFileSync(otherFile, 'data')
	const rules = [
		{ path: home, mode: 'rw' as const },
		{ path: roDir, mode: 'ro' as const },
	]
	const effective = await effectiveFs(rules, rules, [])
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rename',
			path: parent,
			dest: join(home, 'b'),
		}),
		{ code: 'EROFS' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rename',
			path: otherDir,
			dest: parent,
		}),
		{ code: 'EROFS' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'copyFile',
			path: otherFile,
			dest: parent,
		}),
		{ code: 'EROFS' },
	)
	await assert.rejects(
		handleHostFsRequest(effective, {
			op: 'rm',
			path: parent,
			recursive: true,
			force: true,
		}),
		{ code: 'EROFS' },
	)
	assert.equal(readFileSync(roFile, 'utf8'), 'readonly')

	// mkdir on the ancestor and ordinary writes beside the ro mount still work.
	await handleHostFsRequest(effective, {
		op: 'mkdir',
		path: parent,
		recursive: true,
	})
	const sibling = join(parent, 'rw-file.txt')
	await handleHostFsRequest(effective, {
		op: 'writeFile',
		path: sibling,
		data: Buffer.from('ok').toString('base64'),
	})
	await handleHostFsRequest(effective, {
		op: 'rename',
		path: sibling,
		dest: join(parent, 'rw-moved.txt'),
	})
	assert.equal(readFileSync(join(parent, 'rw-moved.txt'), 'utf8'), 'ok')
	await handleHostFsRequest(effective, {
		op: 'rm',
		path: join(parent, 'rw-moved.txt'),
	})
	assert.equal(existsSync(join(parent, 'rw-moved.txt')), false)

	// A nested rw mount under an ro ancestor stays writable.
	const nestedRw = dir('home/a/ro/nested-rw')
	const nestedEffective = await effectiveFs(
		[
			{ path: roDir, mode: 'ro' },
			{ path: nestedRw, mode: 'rw' },
		],
		[
			{ path: roDir, mode: 'ro' },
			{ path: nestedRw, mode: 'rw' },
		],
		[],
	)
	const nestedFile = join(nestedRw, 'ok.txt')
	await handleHostFsRequest(nestedEffective, {
		op: 'writeFile',
		path: nestedFile,
		data: Buffer.from('nested').toString('base64'),
	})
	assert.equal(readFileSync(nestedFile, 'utf8'), 'nested')
})
