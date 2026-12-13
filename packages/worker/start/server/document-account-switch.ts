import {
	createIsomorphicFn,
	getGlobalStartContext,
} from '@tanstack/react-start'
import { getStartContext } from '@tanstack/start-storage-context'

export const accountSwitchEventMetaName = 'kody-account-switch-event'

export const readDocumentAccountSwitchEvent = createIsomorphicFn()
	.server(() =>
		getStartContext({ throwIfNotFound: false })
			? (getGlobalStartContext()?.accountSwitchEvent ?? null)
			: null,
	)
	.client(
		() =>
			document.querySelector<HTMLMetaElement>(
				`meta[name="${accountSwitchEventMetaName}"]`,
			)?.content ?? null,
	)
