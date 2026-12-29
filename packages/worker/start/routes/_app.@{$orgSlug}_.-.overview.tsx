import { createFileRoute, redirect } from '@tanstack/react-router'
import { workspaceStartPath } from '#universal/org-pages.ts'

export const Route = createFileRoute('/_app/@{$orgSlug}_/-/overview')({
	staticData: {
		sessionVerification: 'page-data',
		navigation: { rail: 'workspace', item: 'home' },
		orgScope: {},
		workspaceSwitch: { section: 'home' },
	},
	beforeLoad: ({ params, location }) => {
		throw redirect({
			href:
				workspaceStartPath(params.orgSlug) +
				location.searchStr +
				(location.hash ? '#' + location.hash : ''),
			replace: true,
		})
	},
})
