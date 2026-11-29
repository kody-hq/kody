// effect-edge: TanStack Start server functions
import { loadServerModule } from './load-server-module.ts'
import * as Effect from 'effect/Effect'
import { runEdge } from '@kody-internal/shared/effect/edge.ts'
import { createServerFn } from '@tanstack/react-start'
import { connectSecretsSchema } from '../connect-input.ts'
export const loadConnectSecretSet = createServerFn({ method: 'GET' })
	.validator(connectSecretsSchema)
	.handler(({ data }) =>
		runEdge(
			Effect.gen(function* () {
				const { readConnectSecrets } = yield* loadServerModule(
					'./connect.ts',
					() => import('./connect.ts'),
				)
				return yield* readConnectSecrets('/connect/secret-set', data)
			}),
		),
	)
