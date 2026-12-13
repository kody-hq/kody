import { PackageAppWorkflowsBridge } from "./package-app-bridge-workflows.ts";

export class PackageAppEventsBridge extends PackageAppWorkflowsBridge {
  async packageEventDispatch(
    input: Record<string, unknown>,
    visitTicket?: string | null,
  ) {
    return await this.packageEventDispatchAs(null, input, visitTicket);
  }

  /**
   * events.dispatch from app code: as the bound package when a stamped
   * module calls through its binding (GHSA-5fv3), else as the app package.
   * Same dispatch path as every other surface (`createRunPackageEventTools`).
   */
  protected async packageEventDispatchAs(
    boundPackageId: string | null,
    input: unknown,
    visitTicket?: string | null,
  ) {
    return await this.runWithAuthority({
      callName: "packageEventDispatch",
      storageId: this.ctx.props.packageId,
      visitTicket,
      run: async (callerContext) => {
        // Avoid a top-level package-app -> package-invocations cycle during
        // worker startup. Do not cache: a warm isolate would reuse the
        // first visitor's caller.
        const { createRunPackageEventTools } =
          await import("#worker/package-invocations/service.ts");
        return await createRunPackageEventTools({
          env: this.env,
          baseUrl: this.ctx.props.baseUrl,
          callerContext,
          runPackageContext: {
            packageId: this.ctx.props.packageId,
            kodyId: this.ctx.props.kodyId,
            sourceId: this.ctx.props.sourceId,
          },
          loadedPackageIds: new Set(this.ctx.props.packageStorageGrantIds),
          parentRunRecord: null,
          packageInvokeDepth: 0,
        }).dispatch((input ?? {}) as Record<string, unknown>, boundPackageId);
      },
    });
  }
}
