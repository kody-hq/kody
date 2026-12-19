import { beforeEach, vi } from 'vitest'
import { src } from './org-transfer.ts'

const jobsMock = vi.hoisted(() => ({ jobs: [] as Array<unknown> }))

const memoryVectorMock = vi.hoisted(() => ({
	deleteMemoryVector: vi.fn(async () => {}),
	upsertMemoryVector: vi.fn(async () => {}),
}))

vi.mock('#mcp/memory/memory-vectorize.ts', () => ({
	memoryVectorId: (memoryId: string) => `memory_${memoryId}`,
	deleteMemoryVector: memoryVectorMock.deleteMemoryVector,
	upsertMemoryVector: memoryVectorMock.upsertMemoryVector,
}))

vi.mock('#worker/jobs/jobs-data.ts', () => ({
	jobsData: () => ({
		listJobsForUser: async () => jobsMock.jobs,
	}),
}))

const hubMock = vi.hoisted(() => ({
	serverIds: {} as Record<string, Array<string>>,
}))

vi.mock('#worker/mcp-client/hub-transfer.ts', () => ({
	mcpClientHubTransferStub: ({ userId }: { userId: string }) => ({
		listServerIdsForTransfer: async () => hubMock.serverIds[userId] ?? [],
	}),
}))

beforeEach(() => {
	jobsMock.jobs = []
	hubMock.serverIds = { [src]: ['server-1'] }
	memoryVectorMock.deleteMemoryVector.mockClear()
	memoryVectorMock.upsertMemoryVector.mockClear()
})

export { jobsMock, memoryVectorMock, hubMock }
