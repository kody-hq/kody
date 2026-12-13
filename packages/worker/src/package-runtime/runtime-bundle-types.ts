import type { WorkerLoaderModules } from '#worker/worker-loader-types.ts'
import type { ExecutedPackage } from '#worker/credentials/reported-caller.ts'
import type { StagedCredentialImport } from './module-graph-workspace.ts'
import type {
	BundleArtifactDependency,
	BundleArtifactDynamicDependency,
} from './published-runtime-artifacts.ts'

export type RuntimeBundle = {
	mainModule: string
	modules: WorkerLoaderModules
	reportedCallerModules?: Record<string, ExecutedPackage>
	dependencies: Array<BundleArtifactDependency>
	dynamicDependencies?: Array<BundleArtifactDynamicDependency>
	credentialImports?: Array<StagedCredentialImport>
}
