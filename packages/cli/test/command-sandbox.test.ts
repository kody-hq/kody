import assert from 'node:assert/strict'
import { request } from 'node:http'
import { connect } from 'node:net'
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
	availableSandbox,
	sandboxLaunch,
	bubblewrapArgs,
	parseProxyRule,
	parseSandboxDeclaration,
	planSandbox,
	sandboxEnv,
	SandboxError,
	seatbeltProfile,
	type SandboxPlan,
} from '../src/execution-context/command-sandbox.js'
import {
	HostCommands,
	type HostCommandRunContext,
} from '../src/execution-context/host-commands.js'
import {
	parseMachineCommandDefinition,
	type MachineCommandDefinition,
} from '../src/execution-context/machine-capabilities.js'
import {
	isPublicAddress,
	proxyAllows,
	startSandboxProxy,
} from '../src/execution-context/sandbox-proxy.js'

const onMac = process.platform === 'darwin'
const posixOnly = { skip: process.platform === 'win32' && 'POSIX only' }
const macOnly = { skip: !onMac && 'Seatbelt is macOS only' }

test(
	'the CI shadow command has a private Linux loopback and a read-only source checkout',
	posixOnly,
	async () => {
		const spec = parseMachineCommandDefinition(
			JSON.parse(
				readFileSync(
					new URL('../../../tools/ci/kody-ci-shadow.json', import.meta.url),
					'utf8',
				),
			),
		)
		assert.ok(spec.sandbox && spec.cwd && spec.background)
		assert.deepEqual(spec.exec, [
			'node',
			'/srv/kody/tools/ci/check-provider.ts',
			'run',
		])
		const sandbox = await planSandbox({
			kind: 'bubblewrap',
			declaration: spec.sandbox,
			cwd: spec.cwd,
			programPaths: spec.exec,
			tmp: '/work/temp/test',
			tmpRoot: '/work/temp',
			home: '/home/ci',
			platform: 'linux',
		})
		assert.deepEqual(sandbox.writable, ['/work/temp/test', '/srv/kody-ci'])
		assert.equal(sandbox.network.mode, 'none')
		assert.ok(
			bubblewrapArgs(sandbox, { cwd: spec.cwd, exists: () => null }).includes(
				'--unshare-net',
			),
		)
		const env = sandboxEnv({
			plan: sandbox,
			base: {
				GITHUB_TOKEN: 'github',
				NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN: 'writer',
			},
		})
		assert.equal(env.KODY_SANDBOX, 'bubblewrap')
		assert.equal(env.GITHUB_TOKEN, undefined)
		assert.equal(env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN, undefined)
	},
)

function scratch(prefix: string) {
	return realpathSync(mkdtempSync(join(tmpdir(), prefix)))
}

function plan(overrides: Partial<SandboxPlan> = {}): SandboxPlan {
	return {
		kind: 'seatbelt',
		writable: ['/work/scratch/tmp', '/work/project'],
		tmp: '/work/scratch/tmp',
		tmpRoot: '/work/scratch',
		denied: ['/home/me/.ssh', '/home/me/.npmrc'],
		readable: [],
		readOnly: ['/home/me/Library/LaunchAgents'],
		gitReadOnlyUnder: ['/work/project'],
		network: { mode: 'none' },
		localhost: false,
		env: {},
		...overrides,
	}
}

test('a sandbox declaration parses, and anything unexpected is refused with the field named', () => {
	assert.equal(parseSandboxDeclaration(undefined, 'Command "x"'), undefined)
	assert.equal(parseSandboxDeclaration(false, 'Command "x"'), false)
	assert.deepEqual(
		parseSandboxDeclaration(
			{
				write: ['~/.kody-builds/site'],
				network: ['Registry.npmjs.org', '*.kody.codes', 'example.com:8443'],
				localhost: true,
				env: { PNPM_HOME: '~/.kody-builds/pnpm' },
			},
			'Command "x"',
		),
		{
			write: ['~/.kody-builds/site'],
			network: ['registry.npmjs.org', '*.kody.codes', 'example.com:8443'],
			localhost: true,
			env: { PNPM_HOME: '~/.kody-builds/pnpm' },
		},
	)
	for (const [value, message] of [
		[true, /must be false or an object/],
		[{ write: ['relative/path'] }, /sandbox\.write/],
		[{ write: ['/a/../b'] }, /no "\.\."/],
		[{ network: 'some' }, /sandbox\.network/],
		[{ network: ['https://example.com'] }, /sandbox\.network/],
		[{ network: [] }, /sandbox\.network/],
		[{ localhost: 'yes' }, /sandbox\.localhost/],
		[{ env: { 'BAD-NAME': 'x' } }, /sandbox\.env/],
		[{ shell: true }, /unknown field\(s\): shell/],
	] as const) {
		assert.throws(
			() => parseSandboxDeclaration(value, 'Command "x"'),
			(error: unknown) =>
				error instanceof SandboxError && message.test(error.message),
		)
	}
})

test('a named command definition carries its sandbox field', () => {
	const base = { name: 'build', exec: ['/bin/true'], args: [[]] }
	assert.equal(parseMachineCommandDefinition(base).sandbox, undefined)
	assert.equal(
		parseMachineCommandDefinition({ ...base, sandbox: false }).sandbox,
		false,
	)
	assert.deepEqual(
		parseMachineCommandDefinition({
			...base,
			sandbox: { network: ['registry.npmjs.org'] },
		}).sandbox,
		{ network: ['registry.npmjs.org'] },
	)
	assert.throws(
		() => parseMachineCommandDefinition({ ...base, sandbox: { net: 'all' } }),
		/Command "build" "sandbox" has unknown field\(s\): net/,
	)
})

test('the plan never makes the home folder or a credential location writable', async () => {
	const home = scratch('kody-sbx-home-')
	mkdirSync(join(home, '.ssh'))
	mkdirSync(join(home, 'project'))
	const tmp = scratch('kody-sbx-tmp-')
	const base = {
		kind: 'seatbelt' as const,
		tmp,
		tmpRoot: tmp,
		home,
		platform: 'darwin' as const,
		denylist: [join(home, '.ssh')],
	}
	// cwd at the home folder: the command runs there, read-only.
	const atHome = await planSandbox({ ...base, declaration: {}, cwd: home })
	assert.deepEqual(atHome.writable, [tmp])
	const inProject = await planSandbox({
		...base,
		declaration: { write: ['~/project'], read: ['~/.ssh/known_hosts'] },
		cwd: join(home, 'project'),
		programPaths: [join(home, 'project', 'build.sh'), 'node'],
	})
	assert.deepEqual(inProject.writable, [tmp, join(home, 'project')])
	assert.deepEqual(inProject.gitReadOnlyUnder, [join(home, 'project')])
	assert.ok(inProject.readOnly.includes(join(home, 'project', 'build.sh')))
	assert.ok(inProject.readOnly.includes(join(home, 'Library', 'LaunchAgents')))
	assert.ok(inProject.readable.includes(join(home, '.ssh', 'known_hosts')))
	assert.ok(inProject.denied.includes(join(home, '.ssh')))
	await assert.rejects(
		planSandbox({ ...base, declaration: { write: ['~/'] }, cwd: null }),
		/home folder or contains it/,
	)
	await assert.rejects(
		planSandbox({ ...base, declaration: { write: ['/'] }, cwd: null }),
		/home folder or contains it/,
	)
	await assert.rejects(
		planSandbox({ ...base, declaration: { write: ['~/.ssh'] }, cwd: null }),
		/holds or contains credentials/,
	)
	const gitWritable = await planSandbox({
		...base,
		declaration: { writeGit: true },
		cwd: join(home, 'project'),
	})
	assert.deepEqual(gitWritable.gitReadOnlyUnder, [])
})

test('the Seatbelt profile denies writes, credentials, keychain and network, and allows only what the plan names', () => {
	const profile = seatbeltProfile(plan())
	assert.match(profile, /^\(version 1\)\n\(allow default\)/)
	assert.match(profile, /\(deny file-write\*\)/)
	assert.match(
		profile,
		/\(allow file-write\* \(subpath "\/work\/scratch\/tmp"\) \(subpath "\/work\/project"\)/,
	)
	assert.match(
		profile,
		/\(deny file-read\* file-write\* \(subpath "\/home\/me\/\.ssh"\) \(subpath "\/home\/me\/\.npmrc"\)\)/,
	)
	assert.match(
		profile,
		/\(regex #"\^\\\/work\\\/project\/\(\.\*\/\)\?\\\.git\(\/\|\$\)"\)/,
	)
	assert.match(profile, /com\.apple\.SecurityServer/)
	assert.match(profile, /\(deny network\*\)/)
	assert.doesNotMatch(profile, /allow network/)
	const withProxy = seatbeltProfile(
		plan({
			network: { mode: 'allowlist', hosts: ['example.com'] },
			localhost: true,
		}),
		{ proxyPort: 41234 },
	)
	assert.match(
		withProxy,
		/\(allow network-outbound \(remote ip "localhost:41234"\)\)/,
	)
	assert.match(withProxy, /\(allow network-bind \(local ip "localhost:\*"\)\)/)
	assert.doesNotMatch(
		seatbeltProfile(plan({ network: { mode: 'all' } })),
		/deny network/,
	)
	// A quote in a path cannot end the string.
	assert.match(
		seatbeltProfile(plan({ writable: ['/work/a"b'] })),
		/\(subpath "\/work\/a\\"b"\)/,
	)
})

test('bubblewrap mounts the system read-only, binds the writable folders, hides credentials and drops the network', () => {
	const exists = (path: string) =>
		path === '/home/me/.ssh' || path === '/work/project/.git'
			? 'dir'
			: path === '/home/me/.npmrc'
				? 'file'
				: null
	assert.throws(
		() =>
			bubblewrapArgs(plan({ kind: 'bubblewrap' }), {
				cwd: '/work/project',
				exists,
			}),
		/writeGit/,
	)
	assert.match(
		bubblewrapArgs(plan({ kind: 'bubblewrap', gitReadOnlyUnder: [] }), {
			cwd: '/tmp/read-only',
			exists,
		}).join(' '),
		/--ro-bind \/tmp\/read-only \/tmp\/read-only/,
	)
	const args = bubblewrapArgs(
		plan({ kind: 'bubblewrap', gitReadOnlyUnder: [] }),
		{
			cwd: '/work/project',
			exists,
		},
	)
	const joined = args.join(' ')
	assert.match(joined, /--ro-bind \/ \/ /)
	assert.match(
		joined,
		/--bind \/work\/scratch\/tmp \/work\/scratch\/tmp --bind \/work\/project \/work\/project/,
	)
	assert.match(joined, /--tmpfs \/home\/me\/\.ssh/)
	assert.match(joined, /--ro-bind \/dev\/null \/home\/me\/\.npmrc/)
	assert.match(joined, /--unshare-net/)
	assert.match(joined, /--chdir \/work\/project$/)
	assert.doesNotMatch(
		bubblewrapArgs(
			plan({
				kind: 'bubblewrap',
				gitReadOnlyUnder: [],
				network: { mode: 'all' },
			}),
			{
				cwd: '/',
				exists,
			},
		).join(' '),
		/--unshare-net/,
	)
	assert.throws(
		() =>
			bubblewrapArgs(
				plan({
					kind: 'bubblewrap',
					network: { mode: 'allowlist', hosts: ['a.com'] },
				}),
				{ cwd: '/', exists },
			),
		/macOS only/,
	)
})

test('a sandboxed environment keeps no tokens or agent sockets from the daemon', () => {
	const env = sandboxEnv({
		plan: plan({ env: { CI: '1' } }),
		base: {
			PATH: '/usr/bin',
			HOME: '/home/me',
			GITHUB_TOKEN: 'secret',
			SSH_AUTH_SOCK: '/tmp/agent',
			AWS_SECRET_ACCESS_KEY: 'secret',
			KODY_CONTEXT_KEY_PASSPHRASE: 'secret',
		},

		proxyUrl: 'http://127.0.0.1:9',
	})
	assert.equal(env.PATH, '/usr/bin')
	assert.equal(env.HOME, '/home/me')
	assert.equal(env.GITHUB_TOKEN, undefined)
	assert.equal(env.SSH_AUTH_SOCK, undefined)
	assert.equal(env.AWS_SECRET_ACCESS_KEY, undefined)
	assert.equal(env.KODY_CONTEXT_KEY_PASSPHRASE, undefined)
	assert.equal(env.TMPDIR, '/work/scratch/tmp')
	assert.equal(env.KODY_SANDBOX, 'seatbelt')
	assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:9')
	assert.equal(env.CI, '1')
})

test('the proxy allows only listed hosts and ports and never a private address', async () => {
	const rules = ['registry.npmjs.org', '*.kody.codes', 'example.com:8443'].map(
		parseProxyRule,
	)
	assert.ok(proxyAllows(rules, 'registry.npmjs.org', 443))
	assert.ok(proxyAllows(rules, 'REGISTRY.npmjs.org.', 80))
	assert.ok(!proxyAllows(rules, 'registry.npmjs.org', 22))
	assert.ok(proxyAllows(rules, 'files.kody.codes', 443))
	assert.ok(!proxyAllows(rules, 'kody.codes', 443))
	assert.ok(!proxyAllows(rules, 'evilkody.codes', 443))
	assert.ok(proxyAllows(rules, 'example.com', 8443))
	assert.ok(!proxyAllows(rules, 'example.com', 443))
	for (const address of [
		'127.0.0.1',
		'10.1.2.3',
		'192.168.1.1',
		'169.254.169.254',
		'::1',
		'fd00::1',
		'::ffff:127.0.0.1',
	]) {
		assert.equal(isPublicAddress(address), false, address)
	}
	assert.equal(isPublicAddress('93.184.215.14'), true)

	const proxy = await startSandboxProxy({
		rules: ['allowed.test', 'rebind.test'].map(parseProxyRule),
		lookup: async (host) =>
			host === 'rebind.test'
				? [{ address: '127.0.0.1', family: 4 }]
				: [{ address: '93.184.215.14', family: 4 }],
	})
	try {
		const auth =
			'Basic ' + Buffer.from('kody:' + proxy.password).toString('base64')
		const connectStatus = (target: string, authorization = auth) =>
			new Promise<string>((resolve, reject) => {
				const socket = connect(proxy.port, '127.0.0.1', () => {
					socket.write(
						`CONNECT ${target} HTTP/1.1\r\nhost: ${target}\r\nProxy-Authorization: ${authorization}\r\n\r\n`,
					)
				})
				let data = ''
				socket.on('data', (chunk) => {
					data += chunk.toString()
					if (data.includes('\r\n\r\n')) {
						socket.destroy()
						resolve(data)
					}
				})
				socket.on('error', reject)
			})
		assert.match(
			await connectStatus('allowed.test:443', 'Basic other'),
			/^HTTP\/1.1 407/,
		)
		const denied = await connectStatus('blocked.test:443')
		assert.match(denied, /^HTTP\/1\.1 403/)
		assert.match(denied, /not in this command's network allowlist/)
		assert.match(await connectStatus('rebind.test:443'), /^HTTP\/1\.1 403/)
		const plain = await new Promise<{ status?: number; body: string }>(
			(resolve, reject) => {
				const req = request(
					{
						host: '127.0.0.1',
						port: proxy.port,
						path: 'http://blocked.test/x',
						headers: { 'Proxy-Authorization': auth },
					},
					(res) => {
						let body = ''
						res.on('data', (chunk) => (body += chunk))
						res.on('end', () => resolve({ status: res.statusCode, body }))
					},
				)
				req.on('error', reject)
				req.end()
			},
		)
		assert.equal(plain.status, 403)
		assert.deepEqual([...proxy.refused].sort(), [
			'blocked.test:443',
			'blocked.test:80',
			'rebind.test:443',
		])
	} finally {
		await proxy.close()
	}
})

type Authorized = Parameters<HostCommandRunContext['authorize']>[0]

function sandboxedRun(overrides: Partial<HostCommandRunContext> = {}) {
	const authorized: Array<Authorized> = []
	const run: HostCommandRunContext = {
		runId: 'run_team',
		requesterUserId: 'user_a',
		signal: new AbortController().signal,
		authorize: async (input) => {
			authorized.push(input)
		},
		sandbox: 'required',
		...overrides,
	}
	return { run, authorized }
}

function commandsWith(
	definitions: Array<MachineCommandDefinition>,
	options: ConstructorParameters<typeof HostCommands>[0] = {},
) {
	const logs: Array<string> = []
	const commands = new HostCommands({
		localEnabled: true,
		namedCommand: async (name) =>
			definitions.find((definition) => definition.name === name),
		log: (line) => logs.push(line),
		...options,
	})
	commands.setGrantEnabled(true)
	return { commands, logs }
}

test('a run that must be sandboxed is refused before Kody is asked when the machine has no sandbox', async () => {
	const { commands } = commandsWith([], { sandbox: null, platform: 'linux' })
	const { run, authorized } = sandboxedRun()
	await assert.rejects(
		commands.call('run', { command: 'true' }, run),
		/no bubblewrap.*sandbox_unavailable/s,
	)
	assert.equal(authorized.length, 0)
})

test(
	'"sandbox": false runs a named command unsandboxed, logged and reported to Kody',
	posixOnly,
	async () => {
		const definition = parseMachineCommandDefinition({
			name: 'trusted',
			exec: ['/bin/sh', '-c', 'echo "token=${SECRET_FOR_TEST:-none}"'],
			args: [[]],
			sandbox: false,
		})
		const { commands, logs } = commandsWith([definition], { sandbox: null })
		const { run, authorized } = sandboxedRun()
		process.env.SECRET_FOR_TEST = 'visible'
		try {
			const result = await commands.call('run', { capability: 'trusted' }, run)
			assert.equal((result as { stdout: string }).stdout, 'token=visible\n')
			assert.equal((result as { sandbox?: string }).sandbox, 'off')
		} finally {
			delete process.env.SECRET_FOR_TEST
		}
		assert.equal((authorized[0] as { sandbox?: string }).sandbox, 'off')
		assert.match(logs[0] ?? '', /"trusted" runs unsandboxed for run run_team/)
	},
)

test(
	"a run without the sandbox requirement (the operator's personal work) runs as before",
	posixOnly,
	async () => {
		const { commands } = commandsWith([], { sandbox: null })
		const { run, authorized } = sandboxedRun({ sandbox: undefined })
		const result = (await commands.call(
			'run',
			{ command: 'echo hi' },
			run,
		)) as {
			stdout: string
			sandbox?: string
		}
		assert.equal(result.stdout, 'hi\n')
		assert.equal(result.sandbox, undefined)
		assert.equal((authorized[0] as { sandbox?: string }).sandbox, undefined)
	},
)

test(
	'bubblewrap wraps the launch: a fake bwrap sees the mounts and runs the command after --',
	{ skip: process.platform === 'win32' && 'POSIX only' },
	async () => {
		const dir = scratch('kody-fake-bwrap-')
		const argsFile = join(dir, 'args.txt')
		const fake = join(dir, 'bwrap')
		writeFileSync(
			fake,
			`#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsFile)}\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n`,
		)
		chmodSync(fake, 0o755)
		const project = scratch('kody-sbx-project-')
		const definition = parseMachineCommandDefinition({
			sandbox: { writeGit: true },
			name: 'build',
			exec: ['/bin/sh', '-c', 'echo "tmp=$TMPDIR sandbox=$KODY_SANDBOX"; pwd'],
			args: [[]],
			cwd: project,
		})
		const { commands } = commandsWith([definition], {
			platform: 'linux',
			sandbox: { kind: 'bubblewrap', program: fake },
		})
		const { run, authorized } = sandboxedRun()
		const result = (await commands.call(
			'run',
			{ capability: 'build' },
			run,
		)) as {
			stdout: string
			sandbox?: string
		}
		assert.equal(result.sandbox, 'bubblewrap')
		assert.equal((authorized[0] as { sandbox?: string }).sandbox, 'bubblewrap')
		assert.match(result.stdout, /sandbox=bubblewrap/)
		assert.match(result.stdout, new RegExp(`\\n${project}\\n$`))
		const args = readFileSync(argsFile, 'utf8').split('\n')
		assert.ok(args.includes('--unshare-net'))
		const bind = args.indexOf('--bind')
		assert.ok(bind >= 0)
		assert.ok(args.includes(project))
	},
)

test(
	'Seatbelt: a team run writes only its own folders, cannot read credentials or reach the network',
	macOnly,
	async () => {
		const project = scratch('kody-sbx-project-')
		mkdirSync(join(homedir(), '.ssh'), { recursive: true })
		const fixture = join(
			mkdtempSync(join(homedir(), '.ssh', 'kody-probe-')),
			'key',
		)
		writeFileSync(fixture, 'test')
		assert.equal(readFileSync(fixture, 'utf8'), 'test')
		const outside = scratch('kody-sbx-outside-')
		const definition = parseMachineCommandDefinition({
			name: 'probe',
			exec: [
				'/bin/sh',
				'-c',
				[
					'echo ok > built.txt && echo project=ok',
					`echo x > ${outside}/nope.txt 2>/dev/null; echo outside=$?`,
					'echo x > "$TMPDIR/t" && echo tmp=ok',
					`cat ${JSON.stringify(fixture)} >/dev/null 2>&1; echo ssh=$?`,
					'mkdir -p .git 2>/dev/null; echo x > .git/hook 2>/dev/null; echo git=$?',
					'curl -sS -m 5 http://example.com -o /dev/null 2>/dev/null; echo curl=$?',
					'echo token=${GITHUB_TOKEN:-none}',
				].join('; '),
			],
			args: [[]],
			cwd: project,
		})
		const { commands } = commandsWith([definition])
		const { run } = sandboxedRun()
		process.env.GITHUB_TOKEN = 'secret'
		let result: { stdout: string; sandbox?: string }
		try {
			result = (await commands.call(
				'run',
				{ capability: 'probe' },
				run,
			)) as typeof result
		} finally {
			delete process.env.GITHUB_TOKEN
		}
		assert.equal(result.sandbox, 'seatbelt')
		assert.match(result.stdout, /project=ok/)
		assert.match(result.stdout, /outside=1/)
		assert.match(result.stdout, /tmp=ok/)
		assert.match(result.stdout, /ssh=1/)
		assert.match(result.stdout, /git=1/)
		assert.doesNotMatch(result.stdout, /curl=0/)
		assert.match(result.stdout, /token=none/)
		assert.equal(readFileSync(join(project, 'built.txt'), 'utf8'), 'ok\n')
	},
)

test(
	"Seatbelt: a team run's shell writes its cwd only inside a writable host folder",
	macOnly,
	async () => {
		const folder = scratch('kody-sbx-folder-')
		const { commands } = commandsWith([])
		const write = 'echo x > f.txt 2>/dev/null; echo wrote=$?'
		const readOnly = (await commands.call(
			'run',
			{ command: write, cwd: folder },
			sandboxedRun().run,
		)) as { stdout: string }
		assert.match(readOnly.stdout, /wrote=1/)
		const granted = (await commands.call(
			'run',
			{ command: write, cwd: folder },
			sandboxedRun({ hostMounts: () => [{ path: folder, mode: 'rw' }] }).run,
		)) as { stdout: string }
		assert.match(granted.stdout, /wrote=0/)
		// No cwd: the command's own temp folder.
		const noCwd = (await commands.call(
			'run',
			{ command: 'pwd; echo x > f.txt && echo wrote=$?' },
			sandboxedRun().run,
		)) as { stdout: string }
		assert.match(noCwd.stdout, /kody-sandbox\/cmd-/)
		assert.match(noCwd.stdout, /wrote=0/)
	},
)

test(
	'Seatbelt: a background job runs sandboxed and reports refused hosts in its stderr',
	macOnly,
	async () => {
		const project = scratch('kody-sbx-project-')
		const definition = parseMachineCommandDefinition({
			name: 'fetcher',
			exec: [
				'/bin/sh',
				'-c',
				'curl -sS -m 5 https://blocked.invalid -o /dev/null; echo done',
			],
			args: [[]],
			cwd: project,
			background: true,
			sandbox: { network: ['registry.npmjs.org'] },
		})
		const { commands } = commandsWith([definition])
		const { run } = sandboxedRun()
		const started = (await commands.call(
			'start',
			{ capability: 'fetcher' },
			run,
		)) as {
			commandId: string
		}
		await commands.idle()
		const status = commands.status(started.commandId, run) as {
			sandbox?: string
		}
		assert.equal(status.sandbox, 'seatbelt')
		const output = commands.output(started.commandId, run) as {
			stderr: string
		}
		assert.match(
			output.stderr,
			/\[kody sandbox\] refused network access to blocked\.invalid:443/,
		)
	},
)

test(
	'bubblewrap discovery skips non-executables and run variables only reach the confined program',
	posixOnly,
	async () => {
		const first = scratch('bwrap-invalid-')
		const second = scratch('bwrap-valid-')
		for (const dir of [first, second]) writeFileSync(join(dir, 'bwrap'), '')
		chmodSync(join(second, 'bwrap'), 0o755)
		const sandbox = availableSandbox('linux', { PATH: first + ':' + second })
		assert.equal(sandbox?.program, join(second, 'bwrap'))
		assert.ok(sandbox)
		const launch = await sandboxLaunch({
			platform: 'linux',
			sandbox,
			baseEnv: { PATH: '/usr/bin' },
			extraEnv: { LD_PRELOAD: 'untrusted', PATH: '/custom' },
			declaration: {},
			cwd: null,
			file: '/bin/true',
			argv: [],
		})
		try {
			assert.equal(launch.env.LD_PRELOAD, undefined)
			assert.equal(launch.env.PATH, '/usr/bin')
			assert.deepEqual(launch.argv.slice(launch.argv.indexOf('--') + 1), [
				'/usr/bin/env',
				'LD_PRELOAD=untrusted',
				'PATH=/custom',
				'/bin/true',
			])
		} finally {
			await launch.dispose()
		}
	},
)

test('bubblewrap never restores private scratch storage over the temp mask', () => {
	const tmpRoot = '/tmp/user/kody-sandbox'
	const tmp = tmpRoot + '/cmd-current'
	const isolated = plan({
		kind: 'bubblewrap',
		tmpRoot,
		tmp,
		writable: [tmp],
		gitReadOnlyUnder: [],
	})
	for (const cwd of ['/tmp/user', tmpRoot, tmpRoot + '/cmd-other']) {
		assert.throws(
			() => bubblewrapArgs(isolated, { cwd }),
			/private sandbox scratch/,
		)
	}
	assert.ok(bubblewrapArgs(isolated, { cwd: tmp }).includes(tmp))
})

test(
	'Seatbelt respects a read-only mount both from its writable parent and as the cwd',
	macOnly,
	async () => {
		const parent = scratch('kody-mount-')
		const child = join(parent, 'reference')
		mkdirSync(child)
		const { commands } = commandsWith([])
		const { run } = sandboxedRun({
			hostMounts: () => [
				{ path: parent, mode: 'rw' },
				{ path: child, mode: 'ro' },
			],
		})
		for (const cwd of [parent, child]) {
			const result = await commands.run(
				{
					cwd,
					command:
						'echo x > "' + join(child, 'test') + '" 2>/dev/null; echo child=$?',
				},
				run,
			)
			assert.match(result.stdout, /child=1/)
		}
		const result = await commands.run(
			{ cwd: parent, command: 'echo yes > writable && echo ok' },
			run,
		)
		assert.match(result.stdout, /ok/)
	},
)

test(
	'background jobs stay with the requester and launch scope even for operator opt-outs',
	posixOnly,
	async () => {
		const definition = parseMachineCommandDefinition({
			name: 'probe',
			exec: ['/bin/sh', '-c', 'echo private'],
			args: [[]],
			background: true,
			sandbox: false,
		})
		const { commands } = commandsWith([definition])
		const personal = sandboxedRun({ sandbox: undefined }).run
		const team = sandboxedRun({ requesterOrgId: 'team' })
		const other = sandboxedRun({ requesterOrgId: 'another' })
		const personalJob = await commands.start({ capability: 'probe' }, personal)
		const teamJob = await commands.start({ capability: 'probe' }, team.run)
		await commands.idle()
		assert.match(
			commands.output(personalJob.commandId, personal).stdout,
			/private/,
		)
		assert.deepEqual(
			commands.list(team.run).commands.map((job) => job.commandId),
			[teamJob.commandId],
		)
		assert.deepEqual(commands.list(other.run).commands, [])
		for (const action of ['status', 'output', 'kill']) {
			await assert.rejects(
				commands.call(action, personalJob.commandId, team.run),
				/No background command/,
			)
			await assert.rejects(
				commands.call(action, teamJob.commandId, other.run),
				/No background command/,
			)
		}
		assert.ok(!other.authorized.some((entry) => 'capability' in entry))
	},
)

test('Linux hides host runtime sockets and pins program ancestors before read-only binds', () => {
	const args = bubblewrapArgs(
		plan({
			kind: 'bubblewrap',
			gitReadOnlyUnder: [],
			readOnly: ['/work/project/tools/bin/script.js'],
		}),
		{
			cwd: '/work/project',
			exists: (path) => (path.endsWith('script.js') ? 'file' : 'dir'),
		},
	)
	const joined = args.join(' ')
	assert.ok(
		joined.includes(
			'--bind /work/project/tools /work/project/tools --bind /work/project/tools/bin /work/project/tools/bin --ro-bind /work/project/tools/bin/script.js /work/project/tools/bin/script.js',
		),
	)
	assert.ok(
		joined.indexOf('--tmpfs /run') >
			joined.indexOf('--ro-bind /work/project/tools/bin/script.js'),
	)
})

test(
	'a fixed relative script cannot overwrite itself or replace its directory',
	macOnly,
	async () => {
		const cwd = scratch('kody-sbx-script-')
		const bin = join(cwd, 'bin')
		mkdirSync(bin)
		const script =
			'set +e; echo changed > bin/tool.sh 2>/dev/null; echo write=$?; mv bin moved 2>/dev/null; echo rename=$?; echo ok > sibling'
		writeFileSync(join(bin, 'tool.sh'), script)
		const definition = parseMachineCommandDefinition({
			name: 'tool',
			exec: [
				'/usr/bin/env',
				'LANG=C',
				'/bin/sh',
				'-o',
				'errexit',
				'./bin/tool.sh',
			],
			args: [[]],
			cwd,
		})
		const { commands } = commandsWith([definition])
		const result = await commands.run(
			{ capability: 'tool' },
			sandboxedRun().run,
		)
		assert.match(result.stdout, /write=[1-9]/)
		assert.match(result.stdout, /rename=[1-9]/)
		assert.equal(readFileSync(join(bin, 'tool.sh'), 'utf8'), script)
		assert.equal(readFileSync(join(cwd, 'sibling'), 'utf8'), 'ok\n')
	},
)

test(
	'a missing read-only folder cannot be recreated by a shell in the writable parent',
	macOnly,
	async () => {
		const { effectiveFs } =
			await import('../src/execution-context/fs-access.js')
		const cwd = scratch('kody-sbx-missing-')
		const parent = { path: cwd, mode: 'rw' as const }
		const child = { path: join(cwd, 'missing'), mode: 'ro' as const }
		const { commands } = commandsWith([])
		for (const [grant, policy] of [
			[[parent], [parent, child]],
			[[parent, child], [parent]],
		] as const) {
			const fs = await effectiveFs(grant, policy)
			const result = await commands.run(
				{ cwd, command: 'mkdir missing 2>/dev/null; echo create=$?' },
				sandboxedRun({ hostMounts: () => fs.mounts }).run,
			)
			assert.match(result.stdout, /create=[1-9]/)
		}
	},
)

test(
	'fixed data operands stay writable on repeated runs',
	macOnly,
	async () => {
		const cwd = scratch('kody-sbx-cp-')
		const definition = parseMachineCommandDefinition({
			name: 'copy',
			exec: ['/usr/bin/env', '/bin/cp', 'input.txt', './output.txt'],
			args: [[]],
			cwd,
		})
		const { commands } = commandsWith([definition])
		for (const data of ['first', 'second']) {
			writeFileSync(join(cwd, 'input.txt'), data)
			await commands.run({ capability: 'copy' }, sandboxedRun().run)
			assert.equal(readFileSync(join(cwd, 'output.txt'), 'utf8'), data)
		}
	},
)

test(
	'stale read-only restrictions below a file preserve unrelated mounts',
	posixOnly,
	async () => {
		const { effectiveFs } =
			await import('../src/execution-context/fs-access.js')
		const cwd = scratch('kody-sbx-stale-')
		writeFileSync(join(cwd, 'file'), '')
		const roots = [cwd, scratch('kody-sbx-valid-')].map((path) => ({
			path,
			mode: 'rw' as const,
		}))
		const stale = { path: join(cwd, 'file', 'child'), mode: 'ro' as const }
		for (const [grant, policy] of [
			[roots, [...roots, stale]],
			[[...roots, stale], roots],
		] as const) {
			const { mounts } = await effectiveFs(grant, policy)
			assert.deepEqual(
				mounts
					.map(({ path, mode }) => ({ path, mode }))
					.sort((a, b) => a.path.localeCompare(b.path)),
				[...roots, stale].sort((a, b) => a.path.localeCompare(b.path)),
			)
		}
	},
)

test(
	'Linux restores only the resolver file after hiding runtime sockets',
	posixOnly,
	() => {
		const runtime = scratch('kody-sbx-runtime-')
		const resolverPath = join(runtime, 'resolv.conf')
		writeFileSync(resolverPath, 'nameserver 127.0.0.53')
		const previous = process.env.XDG_RUNTIME_DIR
		try {
			process.env.XDG_RUNTIME_DIR = runtime
			const args = bubblewrapArgs(
				plan({
					kind: 'bubblewrap',
					network: { mode: 'all' },
					gitReadOnlyUnder: [],
				}),
				{ cwd: '/work/project', resolverPath },
			)
			const command = args.join(' ')
			assert.ok(command.includes('--tmpfs ' + runtime))
			assert.ok(
				command.indexOf('--ro-bind ' + resolverPath + ' ' + resolverPath) >
					command.indexOf('--tmpfs ' + runtime),
			)
			assert.ok(!command.includes('--ro-bind ' + runtime + ' '))
		} finally {
			if (previous === undefined) delete process.env.XDG_RUNTIME_DIR
			else process.env.XDG_RUNTIME_DIR = previous
		}
	},
)

test(
	'wrapped commands protect interpreter scripts but leave data operands writable',
	posixOnly,
	async () => {
		const cwd = scratch('kody-sbx-wrapped-')
		const tmp = scratch('kody-sbx-tmp-')
		const base = {
			cwd,
			tmp,
			tmpRoot: tmp,
			kind: 'seatbelt' as const,
			declaration: {},
		}
		for (const exec of [
			['python3', '-W', 'ignore'],
			['env', '-u', 'PYTHONPATH', 'python3', '-X', 'dev'],
			['/usr/bin/env', '/bin/sh'],
			['env', '--', 'NAME=value', 'nice', '-n', '5', 'sh', '-o', 'errexit'],
			['timeout', '-k', '5', '30', 'node', '--conditions', 'production'],
			['nohup', 'bash', '-O', 'extglob', '--'],
		]) {
			const { readOnly } = await planSandbox({
				...base,
				programPaths: [...exec, './bin/script', './result'],
			})
			assert.deepEqual(
				readOnly.filter((path) => path.startsWith(cwd + '/')),
				[join(cwd, 'bin/script')],
				exec.join(' '),
			)
		}
		await assert.rejects(
			planSandbox({ ...base, programPaths: ['env', '-S', 'sh ./script'] }),
			/unsupported env options/,
		)
	},
)
