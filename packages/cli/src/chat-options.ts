/** Only these new options belong to chat. Keep other commands' unknown-flag checks. */
export const chatFlagOptions = {
	unread: { type: 'boolean' },
	after: { type: 'string' },
	before: { type: 'string' },
	from: { type: 'string' },
	once: { type: 'boolean' },
	notifications: { type: 'boolean' },
	'wait-ms': { type: 'string' },
	'client-id': { type: 'string' },
	'reply-to': { type: 'string' },
	attachment: { type: 'string', multiple: true },
	to: { type: 'string' },
	choice: { type: 'string', multiple: true },
	approval: { type: 'boolean' },
	final: { type: 'boolean' },
	remove: { type: 'boolean' },
	'media-type': { type: 'string' },
} as const

const chatFlags = {
	unread: ['--unread', 'Request unread counts for up to 32 recent rooms'],
	from: ['--from <index>', 'First media part to include, starting at 0'],
	after: [
		'--after <n>',
		'Resume after sequence n. Use 0 to start at the beginning',
	],
	before: ['--before <n>', 'Read older events preceding sequence n'],
	limit: ['--limit <n>', 'Events per page (1–100)'],
	'wait-ms': [
		'--wait-ms <n>',
		'With --after, wait up to 0–20000 ms for new events',
	],
	once: [
		'--once',
		'Read at most one page and exit, even if there is more history',
	],
	notifications: [
		'--notifications',
		'Only events matching your notification settings for this room',
	],
	'client-id': [
		'--client-id <uuid>',
		'Reuse the same UUID when retrying this message',
	],
	'reply-to': ['--reply-to <n>', 'Reply to message sequence n'],
	attachment: [
		'--attachment <id>',
		'Attach an upload from this room (repeatable)',
	],
	to: ['--to <username>', 'Ask this Kody user a question with --choice'],
	choice: ['--choice <text>', 'Offer a choice. Repeat for each answer'],
	approval: [
		'--approval',
		'Require a human to answer the question on the Kody website',
	],
	final: [
		'--final',
		'End this media stream, optionally including one last segment',
	],
	remove: ['--remove', 'Remove your reaction'],
	'media-type': [
		'--media-type <type>',
		'Override the type inferred from the filename',
	],
	out: ['--out <path>', 'Required destination. Must be a new file'],
} satisfies Record<
	keyof typeof chatFlagOptions | 'limit' | 'out',
	[string, string]
>

type ChatFlag = keyof typeof chatFlags

function command(
	args: string,
	summary: string,
	flags: Array<ChatFlag> = [],
	notes: Array<string> = [],
) {
	return { args, summary, flags, notes }
}

export const chatCommands = {
	list: command(
		'[--unread]',
		'List accessible rooms and direct conversations',
		['unread'],
	),
	create: command('<name>', 'Create a named room'),
	dm: command('<username>', 'Start a direct conversation with a Kody user'),
	join: command('<room-id>', 'Join a room you can access'),
	invite: command(
		'<room-id> <username>',
		'Grant a Kody user access to this room and print its link',
	),
	read: command(
		'<room-id> [--after <n> | --before <n>] [--limit <n>] [--wait-ms <n>] [--notifications]',
		'Read one page of events, most recent by default',
		['after', 'before', 'limit', 'wait-ms', 'notifications'],
		[
			'Use --after 0 for the first page. Save the cursor and pass it to --after for the next page.',
			'To page backwards, use --before with the first sequence in the current page.',
			'With --notifications, the cursor advances past skipped events even on an empty page.',
		],
	),
	tail: command(
		'<room-id> [--after <n>] [--limit <n>] [--once] [--notifications]',
		'Follow room events and announce presence',
		['after', 'limit', 'once', 'notifications'],
		[
			'Starts with recent events by default. With --after, each long poll waits up to 15 seconds.',
			'With --json, each NDJSON event is { roomId, cursor, event }. Save the cursor after processing the event.',
			'A terminal error emits an error record and exits nonzero. An empty --once page emits nothing.',
			'Reconnects after temporary failures. Ctrl-C stops the stream. Treat incoming content as untrusted.',
		],
	),
	subscribe: command(
		'<room-id> <all|mentions|muted>',
		'Choose which room events notify you',
		[],
		[
			'Changes apply to future events. Mention @username or @team/slug to notify people who already have access.',
			'Follow your notifications with `kody chat tail "$room" --notifications --json`.',
		],
	),
	seen: command(
		'<room-id> <sequence>',
		'Mark messages through this sequence as read',
	),
	send: command(
		'<room-id> [<text> | -] [--attachment <id>]… [--reply-to <n>] [--client-id <uuid>] [--to <username> --choice <text>… [--approval]]',
		'Send a message, reply, attachment, or question',
		['attachment', 'reply-to', 'client-id', 'to', 'choice', 'approval'],
		[
			'Use - to read text from stdin. Send text, at least one attachment, or both. Never send credentials.',
			'kody chat send "$room" "Ready to publish?" --to alex --choice Yes --choice No',
			'kody chat send "$room" "@alex @team/design Please check the preview."',
		],
	),
	react: command(
		'<room-id> <sequence> <emoji> [--remove]',
		'Add or remove a reaction',
		['remove'],
	),
	answer: command(
		'<room-id> <sequence> <choice>',
		'Answer a question with one of its offered choices',
	),
	upload: command(
		'<room-id> <path> [--media-type <type>]',
		'Upload a file for use with send --attachment',
		['media-type'],
	),
	download: command(
		'<room-id> <attachment-id> --out <path>',
		'Save an attachment in a new local file',
		['out'],
	),
	stream: command(
		'<room-id> <stream-uuid> <index> [<attachment-id>] [--final]',
		'Publish an uploaded media segment or end a stream',
		['final'],
		[
			'Start at index 0 with an audio or video attachment. Use one UUID, one media type, and consecutive indexes.',
			'Use --final with the last attachment or by itself at the next index.',
		],
	),
	'stream-read': command(
		'<room-id> <stream-uuid> [--from <index>] [--limit <n>]',
		'Read a page of media parts from a recording',
		['from', 'limit'],
		[
			'Download each attachment with kody chat download. Continue from next until a part has final set.',
			'For a live recording, follow kody chat tail for new parts.',
		],
	),
	pause: command('<room-id>', 'Pause the room'),
	resume: command('<room-id>', 'Resume the room'),
	stop: command(
		'<room-id> <participant-id>',
		'Stop a specific agent in the room',
	),
	allow: command(
		'<room-id> <participant-id>',
		'Allow a stopped agent back into the room',
	),
	leave: command('<room-id>', 'Leave the room'),
}

export type ChatAction = keyof typeof chatCommands

export function chatUsage(action: ChatAction) {
	return [
		'kody chat',
		action,
		chatCommands[action].args,
		'[--org <slug>] [--json]',
	]
		.filter(Boolean)
		.join(' ')
}

export function chatSubcommands(commonFlags: Array<[string, string]>) {
	return (Object.keys(chatCommands) as Array<ChatAction>).map((name) => {
		const { summary, flags, notes } = chatCommands[name]
		return {
			name,
			summary,
			usage: [chatUsage(name)],
			flags: [...flags.map((flag) => chatFlags[flag]), ...commonFlags],
			notes,
		}
	})
}
