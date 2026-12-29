import type { DeviceAction } from '../../contract.ts'
import type { manifest } from './manifest.ts'
import {
	status,
	contacts,
	conversations,
	latest,
	messages,
	search,
	context,
} from './read.ts'
import { changes } from './changes.ts'
import { draft } from './review.ts'
import { send, receipt } from './send.ts'

export const actions = {
	status,
	contacts,
	conversations,
	latest,
	messages,
	search,
	context,
	changes,
	draft,
	send,
	receipt,
} satisfies Record<keyof typeof manifest.actions, DeviceAction>
