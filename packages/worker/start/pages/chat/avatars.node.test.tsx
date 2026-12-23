import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import type { ChatActor } from '#universal/kody-chat.ts'
import { Avatar, ChatActorProvider } from './shared.tsx'

const writer: ChatActor = {
	id: 'original',
	kind: 'human',
	name: '@writer',
	username: 'writer',
	profile: null,
	source: 'website',
}
const self = {
	...writer,
	id: 'new-owner',
	avatarUrl: '/profiles/writer/avatar/me.png',
}

function render(actor: ChatActor, current: string | null) {
	const participant = {
		actor: { ...writer, username: 'renamed', avatarUrl: current },
		online: true,
		stopped: false,
		canControl: false,
	}
	return renderToStaticMarkup(
		<ChatActorProvider snapshot={{ self, participants: [participant] }}>
			<Avatar actor={actor} />
		</ChatActorProvider>,
	)
}

test('live messages and old pages use current photos by actor ID, including explicit removals', () => {
	const current = '/profiles/renamed/avatar/new.webp'
	const oldPage = { ...writer, avatarUrl: '/profiles/writer/avatar/old.png' }
	for (const actor of [writer, oldPage]) {
		const html = render(actor, current)
		expect(html).toContain(
			`<img src="${current}" alt="" width="36" height="36"`,
		)
		expect(html).not.toContain(self.avatarUrl)
	}
	expect(render({ ...writer, id: self.id }, current)).toContain(
		`src="${self.avatarUrl}"`,
	)
	const removed = render(oldPage, null)
	expect(removed).not.toContain('<img')
	expect(removed).toContain('>W</span>')
	expect(removed).toContain('width:36px;height:36px')
})

test('a newer removal in the roster clears the viewer’s previous photo too', () => {
	const participant = {
		actor: { ...self, avatarUrl: null },
		online: true,
		stopped: false,
		canControl: false,
	}
	const html = renderToStaticMarkup(
		<ChatActorProvider snapshot={{ self, participants: [participant] }}>
			<Avatar actor={self} />
		</ChatActorProvider>,
	)
	expect(html).toContain('>W</span>')
	expect(html).not.toContain(self.avatarUrl)
})

test('a former participant retains their page photo and an agent keeps the robot at the same size', () => {
	const html = renderToStaticMarkup(
		<ChatActorProvider snapshot={{ self, participants: [] }}>
			<Avatar
				actor={{ ...writer, avatarUrl: '/profiles/renamed/avatar/new.webp' }}
				size={32}
				online
			/>
			<Avatar
				actor={{ ...self, kind: 'agent', source: 'api-token', id: 'bot' }}
				size={32}
			/>
		</ChatActorProvider>,
	)
	expect(html).toContain(
		'<img src="/profiles/renamed/avatar/new.webp" alt="" width="32" height="32"',
	)
	expect(html).toContain('data-icon="robot"')
	expect(html).not.toContain(self.avatarUrl)
})
