import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { runInNewContext } from 'node:vm'
import type {
	DeviceCommand,
	DeviceExtensionHost,
	OperationReceipt,
} from '../src/contract.ts'
import { automationSource } from '../src/catalog/imessage/mac/automation.ts'
import { dialogSource } from '../src/catalog/imessage/mac/dialog.ts'

// Run the actual provider against synthetic, in-memory messages. The VM
// has no bridge to macOS. Never launch a process, open Contacts or send.
export function fixture() {
	const file = ':memory:'
	const db = new DatabaseSync(file)
	db.exec(
		'CREATE TABLE chat(guid TEXT,chat_identifier TEXT,display_name TEXT,service_name TEXT);' +
			'CREATE TABLE handle(id TEXT);' +
			'CREATE TABLE message(guid TEXT,text TEXT,attributedBody BLOB,date INTEGER,is_from_me INTEGER,handle_id INTEGER,is_read INTEGER,associated_message_type INTEGER,date_retracted INTEGER);' +
			'CREATE TABLE chat_message_join(chat_id INTEGER,message_id INTEGER);' +
			'CREATE TABLE chat_handle_join(chat_id INTEGER,handle_id INTEGER);' +
			'CREATE TABLE message_attachment_join(message_id INTEGER,attachment_id INTEGER);' +
			'CREATE INDEX m_chat ON chat_message_join(chat_id,message_id);' +
			'CREATE INDEX m_message ON chat_message_join(message_id);' +
			'CREATE INDEX c_handle ON chat_handle_join(chat_id);' +
			'CREATE INDEX a_message ON message_attachment_join(message_id);' +
			"INSERT INTO chat VALUES ('iMessage;-;+15555550123','+15555550123',NULL,'iMessage')," +
			"('iMessage;+;group','group','Dinner plans','iMessage')," +
			"('RCS;-;jamie@example.invalid','jamie@example.invalid',NULL,'RCS')," +
			"('iMessage;+;former','former','Former group','iMessage')," +
			"('SMS;-;+15555550124','+15555550124',NULL,'SMS');" +
			"INSERT INTO handle VALUES ('+15555550123'),('another@example.invalid'),('jamie@example.invalid'),('+15555550124');" +
			'INSERT INTO chat_handle_join VALUES (1,1),(2,1),(2,2),(3,3),(4,1),(5,4);',
	)
	const insert = db.prepare('INSERT INTO message VALUES(?,?,NULL,?,?,?,?,?,?)')
	const link = db.prepare('INSERT INTO chat_message_join VALUES(?,?)')
	const add = (
		chat: number,
		text: string | null,
		at: number | bigint | null,
		sender = 1,
		opts: {
			outgoing?: boolean
			read?: boolean
			reaction?: number
			retracted?: boolean
			attachment?: boolean
		} = {},
	) => {
		const id = Number(
			insert.run(
				crypto.randomUUID(),
				text,
				at,
				Number(!!opts.outgoing),
				sender,
				Number(!!opts.read),
				opts.reaction ?? 0,
				Number(!!opts.retracted),
			).lastInsertRowid,
		)
		link.run(chat, id)
		if (opts.attachment)
			db.prepare('INSERT INTO message_attachment_join VALUES(?,?)').run(id, id)
		return id
	}
	// A pure fixture, including for every permission, app-control and Contacts call.
	const mock = [
		'function database(){return ' + JSON.stringify(file) + ';}',
		"function runnerInfo(){return 'desktop';}",
		"function automationStatus(){return 'not-determined';}",
		"function contactsAccess(){return {authorization:'authorized',readable:true,issue:null};}",
		'function contactPredicate(handle){return handle;}',
		'function fetchContacts(predicate,all){',
		" var jamie={name:'Jamie Reed',id:'1',phoneNumbers:['+1 (555) 555-0123'],emailAddresses:['Jamie@example.invalid']};",
		" var other={name:'Jamie Park',id:'2',phoneNumbers:['+1 (555) 555-0124'],emailAddresses:[]};",
		' if (all) return fixtureContacts;',
		' var key=normalizedHandle(predicate);',
		" if (key==='15555550123' || key==='jamie@example.invalid') return [jamie];",
		" return key==='15555550124' ? [other] : [];}",
		"var fixtureContacts=[{name:'Jamie Reed',id:'1',phoneNumbers:['+1 (555) 555-0123'],emailAddresses:['Jamie@example.invalid']}];",
		"function reviewOnMac(){throw new Error('Unexpected review');}",
		"function automate(){throw new Error('Unexpected automation');}",
	].join('\n')
	let overrides = ''
	const host = (spec: { file: string; args: Array<string>; stdin: string }) => {
		assert.equal(spec.file, '/usr/bin/osascript')
		assert.deepEqual(spec.args, ['-l', 'JavaScript', '-'])
		const inert = spec.stdin
			.replace(automationSource, '')
			.replace(dialogSource, '')
		assert.doesNotMatch(inert, /tell application "Messages"|\.runModal/)

		const bridge = {
			ObjC: { import() {}, unwrap: (value: unknown) => value },
			$: {
				NSFileManager: { defaultManager: { fileExistsAtPath: () => true } },
				NSProcessInfo: {
					processInfo: { operatingSystemVersionString: 'fixture' },
				},
				NSThread: { sleepForTimeInterval() {} },
				CNContact: { predicateForContactsMatchingName: (s: string) => s },
			},
			sqlite(file: string, args: Array<string>, sql: string) {
				assert.equal(file, '/usr/bin/sqlite3')
				assert.equal(args.at(-1), ':memory:')
				if (args.length === 1) {
					// The synthetic automation stub may record a mock outgoing row.
					db.exec(sql)
					return { code: 0, stdout: '', stderr: '' }
				}
				assert.ok(args.includes('-readonly'))
				const statement = db.prepare(sql)
				statement.setReadBigInts(true)
				const rows = statement.all()
				return {
					code: 0,
					stdout: JSON.stringify(rows, (_key, value) =>
						typeof value === 'bigint' ? Number(value) : value,
					),
					stderr: '',
				}
			},
		}
		const shim =
			"function task(f,a,s){return sqlite(f,a,s)} function libraryIdentity(){return 'memory'}"
		const stdout = runInNewContext(
			[inert, shim, mock, overrides, 'run()'].join('\n'),
			bridge,
			{ timeout: 3000 },
		) as string
		return { exitCode: 0, stdout }
	}
	const receipts = new Map<string, OperationReceipt>()
	const device: DeviceExtensionHost = {
		contextId: 'fixture',
		command: async (spec: DeviceCommand) => host(spec),
		sign: async (value) => 'fixture:' + value,
		verify: async (value, signature) => signature === 'fixture:' + value,
		claim: async (id) => {
			const prior = receipts.get(id)
			if (prior) return prior
			receipts.set(id, { state: 'pending', updatedAt: Date.now() })
			return null
		},
		finish: async (id, state) => {
			if (receipts.get(id)?.state !== 'pending') return false
			receipts.set(id, { state, updatedAt: Date.now() })
			return true
		},
		receipt: async (id) => receipts.get(id) ?? null,
	}
	return {
		db,
		add,
		host,
		device,
		receipts,
		override(code: string) {
			overrides = code
		},
		close: () => db.close(),
	}
}
