import { createFileRoute, redirect } from '@tanstack/react-router'
import { routes } from '#universal/routes.ts'

/** Old links and emails: Waiting across workspaces is now the Inbox. */
export const Route = createFileRoute('/_app/account_/waiting')({
	staticData: { navigation: { rail: 'account', item: 'inbox' } },
	beforeLoad: ({ location }) => {
		throw redirect({
			href:
				routes.accountInbox.href() +
				location.searchStr +
				(location.hash ? `#${location.hash}` : ''),
			statusCode: 302,
		})
	},
})
