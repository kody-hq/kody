import { requestLineage } from "#worker/request-context/request-context.ts";
import {
  createDynamicCallableWorkflow,
  type PackageWorkflowCreateInput,
} from "./package-workflows.ts";
import { entitlementEmailForOwner } from "#worker/request-context/owner-id.ts";
import { PackageAppRealtimeBridge } from "./package-app-bridge-realtime.ts";

export class PackageAppWorkflowsBridge extends PackageAppRealtimeBridge {
  async workflowCreate(input: unknown, visitTicket?: string | null) {
    return await this.runWithAuthority({
      callName: "workflowCreate",
      storageId: null,
      visitTicket,
      run: async (callerContext) => {
        const { request } = callerContext;
        if (!request) {
          throw new Error("workflows.create requires a package app user.");
        }
        return await createDynamicCallableWorkflow({
          env: this.env,
          userId: this.ctx.props.userId,
          userEmail: entitlementEmailForOwner(
            callerContext,
            this.ctx.props.userId,
          ),
          packageContext: {
            packageId: this.ctx.props.packageId,
            kodyId: this.ctx.props.kodyId,
            sourceId: this.ctx.props.sourceId,
          },
          body: input as PackageWorkflowCreateInput,
          lineage: requestLineage(request),
        });
      },
    });
  }
}
