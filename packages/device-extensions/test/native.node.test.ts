import { test } from 'vitest'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dialogSource } from '../src/catalog/imessage/mac/dialog.ts'
import { automationSource } from '../src/catalog/imessage/mac/automation.ts'

const sandbox = {} as {
	automationScript: (chat: boolean) => string
	automationPreamble: () => string
	destinationScript: (chat: boolean) => string
	automate: (params: Record<string, unknown>) => void
	task: (file: string, args: Array<string>, input: string) => void
}

runInNewContext(automationSource, sandbox)

test.runIf(process.platform === 'darwin')(
	'both Messages scripts compile without running or sending',
	() => {
		const root = mkdtempSync(join(tmpdir(), 'imessage-compile-'))
		try {
			for (const chat of [false, true]) {
				const script = sandbox.automationScript(chat)
				assert.ok(script.includes('tell application "Messages"'))
				assert.equal(script.includes('chat id'), chat)
				const compiled = spawnSync(
					'/usr/bin/osacompile',
					['-o', join(root, 'test.scpt'), '-e', script],
					{ encoding: 'utf8', timeout: 15000 },
				)
				assert.equal(compiled.status, 0, compiled.stderr)
			}
		} finally {
			rmSync(root, { recursive: true, force: true })
		}
	},
)

test.runIf(process.platform === 'darwin')(
	'only the inert JSON reader runs and round-trips arbitrary text over standard input',
	() => {
		const target = 'test@example.invalid'
		const body = '  Exact "quotes" 💬\nA second line & a backslash \\ \n'
		const echo =
			sandbox.automationPreamble() +
			'  return addressText & linefeed & bodyText\nend run'
		assert.doesNotMatch(echo, /tell application|\bsend\b/)
		const proc = spawnSync('/usr/bin/osascript', ['-e', echo], {
			input: JSON.stringify({ target, body, expirySeconds: 1 }),
			encoding: 'utf8',
			timeout: 10000,
		})
		assert.equal(proc.status, 0, proc.stderr)
		assert.equal(proc.stdout, target + '\n' + body + '\n')
	},
)

test.runIf(process.platform === 'darwin')(
	'both scripts check the deadline after choosing a target and immediately before submission',
	() => {
		for (const chat of [false, true]) {
			const script = sandbox.automationScript(chat)
			const check = script.slice(
				sandbox.destinationScript(chat).length,
				script.indexOf('    send bodyText'),
			)
			// Exercise only Foundation. Never run the destination or send code.
			const probe =
				sandbox.automationPreamble() + check + '  return "valid"\nend run'
			assert.doesNotMatch(probe, /tell application|\bsend\b/)
			for (const [offset, expected] of [
				[-10, 'expired'],
				[60, 'valid'],
			] as const) {
				const result = spawnSync('/usr/bin/osascript', ['-e', probe], {
					input: JSON.stringify({
						target: 'test@example.invalid',
						body: 'fixture',
						expirySeconds: Date.now() / 1000 + offset,
					}),
					encoding: 'utf8',
					timeout: 10000,
				})
				assert.equal(result.status, 0, result.stderr)
				assert.equal(result.stdout.trim(), expected)
			}
		}
	},
)

test('neither automation command exposes a recipient or body in its arguments', () => {
	for (const chatId of [1, undefined]) {
		const target = 'fixture@example.invalid',
			body = 'Private synthetic text.'
		const expiresAt = new Date(Date.now() + 60_000).toISOString()
		let intercepted = false
		sandbox.task = (file: string, args: Array<string>, input: string) => {
			intercepted = true
			assert.equal(file, '/usr/bin/osascript')
			assert.equal(args.length, 2)
			assert.equal(args[0], '-e')
			assert.ok(!args.join(' ').includes(target))
			assert.ok(!args.join(' ').includes(body))
			assert.deepEqual(JSON.parse(input), {
				target,
				body,
				expirySeconds: Date.parse(expiresAt) / 1000,
				participants: chatId ? [target] : [],
			})
		}
		sandbox.automate({
			chatId,
			expiresAt,
			thread: { guid: target, participants: [target] },
			recipient: target,
			text: body,
		})
		assert.equal(intercepted, true)
	}
})

test.runIf(process.platform === 'darwin')(
	'the optional AppKit review is read-only and scrolls the full message and all addresses, with Cancel as default',
	() => {
		const script =
			"ObjC.import('AppKit');\n" +
			dialogSource.split('function reviewOnMac')[0] +
			[
				'function run(){',
				"var addresses=Array.from({length:15},function(_,i){return 'person'+i+'@example.invalid';});",
				"var body='This is synthetic.\\n'.repeat(300);",
				"var a=reviewDialog({thread:{participants:addresses},text:body,service:'iMessage'});",
				'var window=a.window;window.contentView.layoutSubtreeIfNeeded;',
				'var fields=[1,3].map(function(i){var s=a.accessoryView.subviews.objectAtIndex(i);var t=s.documentView;',
				"return {scroll:t.frame.size.height>s.frame.size.height,editable:!!t.editable,exact:ObjC.unwrap(t.string)===(i===1?body:addresses.join('\\n'))};});",
				'var buttons=[0,1].map(function(i){var b=a.buttons.objectAtIndex(i);return [ObjC.unwrap(b.title),ObjC.unwrap(b.keyEquivalent)];});',
				'return JSON.stringify({fields:fields,buttons:buttons});}',
			].join('\n')
		const proc = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-'], {
			input: script,
			encoding: 'utf8',
			timeout: 10000,
		})
		assert.equal(proc.status, 0, proc.stderr)
		const flags = { scroll: true, editable: false, exact: true }
		assert.deepEqual(JSON.parse(proc.stdout), {
			fields: [flags, flags],
			buttons: [
				['Cancel', '\r'],
				['Send', ''],
			],
		})
	},
)
