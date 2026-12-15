import { orgDeleteCapability } from './org-delete.ts'
import { orgRestoreCapability } from './org-restore.ts'
import { resourceRestoreCapability } from './resource-restore.ts'
import { orgUpdateCapability } from './org-update.ts'
import {
	packageSessionInsightsCapability,
	sessionInsightsDeleteCapability,
	sessionInsightsGetCapability,
} from './session-insights.ts'
import { packageAppCustomHostnameAddCapability } from './package-app-custom-hostname-add.ts'
import { packageAppCustomHostnameDeleteCapability } from './package-app-custom-hostname-delete.ts'
import { packageAppCustomHostnameListCapability } from './package-app-custom-hostname-list.ts'
import { packageAppCustomHostnameSyncCapability } from './package-app-custom-hostname-sync.ts'

import { defineDomain } from '../define-domain.ts'
import { domainDescriptor } from './descriptor.ts'

export const frontLocalCapabilities = [
	orgDeleteCapability,
	orgRestoreCapability,
	resourceRestoreCapability,
	orgUpdateCapability,
	packageSessionInsightsCapability,
	sessionInsightsDeleteCapability,
	sessionInsightsGetCapability,
	packageAppCustomHostnameAddCapability,
	packageAppCustomHostnameDeleteCapability,
	packageAppCustomHostnameListCapability,
	packageAppCustomHostnameSyncCapability,
]

export const frontLocalDomain = defineDomain({
	...domainDescriptor,
	capabilities: frontLocalCapabilities,
})
