import { publishedCommitMovedDuringPublishMessage } from './publish-concurrency-caller-error.ts'

export class PublishSupersededError extends Error {
	readonly retryable = true

	constructor() {
		super(publishedCommitMovedDuringPublishMessage)
		this.name = 'PublishSupersededError'
	}
}
