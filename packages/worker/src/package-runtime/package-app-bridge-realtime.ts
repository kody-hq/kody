import { packageRealtimeSessionRpc } from "./realtime-session.ts";
import {
  outboundTimeoutMs,
  withDeadline,
} from "@kody-internal/shared/with-deadline.ts";
import { PackageAppCredentialsBridge } from "./package-app-bridge-credentials.ts";

export class PackageAppRealtimeBridge extends PackageAppCredentialsBridge {
  protected getRealtimeSessionRpc() {
    const { preview, visitAudience, baseUrl } = this.ctx.props;
    return packageRealtimeSessionRpc({
      env: this.env,
      userId: this.ctx.props.userId,
      packageId: this.ctx.props.packageId,
      kodyId: this.ctx.props.kodyId,
      sourceId: this.ctx.props.sourceId,
      baseUrl,
      ...(preview && {
        preview: { ...preview, origin: visitAudience?.host ?? baseUrl },
      }),
    });
  }

  async realtimeEmit(input: { sessionId: string; data: unknown }) {
    return await withDeadline(
      {
        label: "realtime_session.emit",
        timeoutMs: outboundTimeoutMs.durableObject,
      },
      () => this.getRealtimeSessionRpc().emit(input.sessionId, input.data),
    );
  }

  async realtimeBroadcast(input: {
    data: unknown;
    topic?: string | null;
    facet?: string | null;
  }) {
    return await withDeadline(
      {
        label: "realtime_session.broadcast",
        timeoutMs: outboundTimeoutMs.durableObject,
      },
      () => this.getRealtimeSessionRpc().broadcast(input),
    );
  }

  async realtimeListSessions(input?: {
    topic?: string | null;
    facet?: string | null;
  }) {
    return await withDeadline(
      {
        label: "realtime_session.list_sessions",
        timeoutMs: outboundTimeoutMs.durableObject,
      },
      () => this.getRealtimeSessionRpc().listSessions(input),
    );
  }

  async realtimeDisconnect(input: {
    sessionId: string;
    code?: number | null;
    reason?: string | null;
  }) {
    return await withDeadline(
      {
        label: "realtime_session.disconnect",
        timeoutMs: outboundTimeoutMs.durableObject,
      },
      () =>
        this.getRealtimeSessionRpc().disconnect(input.sessionId, {
          code: input.code ?? undefined,
          reason: input.reason ?? undefined,
        }),
    );
  }
}
