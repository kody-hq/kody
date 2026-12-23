import SwiftUI
import WidgetKit

// Shared by the widget extension and, in debug builds, the app (to render the
// widget offscreen without a Home Screen).

struct WidgetRun: Decodable, Identifiable {
    let id: String
    let name: String
    let status: String
    let startedAt: String?
}

struct WidgetJob: Decodable, Identifiable {
    let id: String
    let name: String
    let nextRunAt: String?
    let scheduleSummary: String?
}

struct WidgetPayload: Decodable {
    let workspace: String?
    let recentRuns: [WidgetRun]
    let upcomingJobs: [WidgetJob]
}

enum WidgetState {
    case signedOut
    case failed
    case loaded(WidgetPayload)
}

/// Fetches `GET /mobile/widget` with the read-only token the app stored.
func loadWidgetState() async -> WidgetState {
    guard let credential = KodyWidgetStore.credential,
          let url = URL(string: credential.origin + "/mobile/widget") else { return .signedOut }
    var request = URLRequest(url: url)
    request.setValue("Bearer \(credential.token)", forHTTPHeaderField: "Authorization")
    request.cachePolicy = .reloadIgnoringLocalCacheData
    let session = URLSession(configuration: .ephemeral)
    guard let (data, response) = try? await session.data(for: request),
          let http = response as? HTTPURLResponse else { return .failed }
    if http.statusCode == 401 || http.statusCode == 403 {
        KodyWidgetStore.needsToken = true
        return .signedOut
    }
    guard http.statusCode == 200,
          let payload = try? JSONDecoder().decode(WidgetPayload.self, from: data) else { return .failed }
    return .loaded(payload)
}

extension WidgetPayload {
    static let sample = WidgetPayload(
        workspace: "kody",
        recentRuns: [
            WidgetRun(id: "1", name: "Daily digest", status: "success", startedAt: nil),
            WidgetRun(id: "2", name: "Sync issues", status: "error", startedAt: nil),
            WidgetRun(id: "3", name: "Backup notes", status: "running", startedAt: nil),
        ],
        upcomingJobs: [WidgetJob(id: "j", name: "Daily digest", nextRunAt: nil, scheduleSummary: "Every day at 9:00")]
    )
}

private let isoFormatter: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
}()

private func parseDate(_ value: String?) -> Date? {
    guard let value else { return nil }
    return isoFormatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
}

private func statusColor(_ status: String) -> Color {
    switch status {
    case "success", "succeeded", "completed", "ok": return .green
    case "error", "failed", "failure": return .red
    case "running", "pending", "queued": return .orange
    default: return .gray
    }
}

struct KodyWidgetView: View {
    let family: WidgetFamily
    let state: WidgetState

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Kody").font(.caption.bold())
                Spacer()
                if case .loaded(let payload) = state, let workspace = payload.workspace {
                    Text("@\(workspace)").font(.caption2).foregroundStyle(.secondary)
                }
            }
            switch state {
            case .signedOut:
                Spacer()
                Text("Open Kody to sign in").font(.footnote).foregroundStyle(.secondary)
                Spacer()
            case .failed:
                Spacer()
                Text("Couldn't reach Kody").font(.footnote).foregroundStyle(.secondary)
                Spacer()
            case .loaded(let payload):
                loaded(payload)
            }
        }
    }

    @ViewBuilder
    private func loaded(_ payload: WidgetPayload) -> some View {
        let runLimit = family == .systemSmall ? 3 : 4
        if payload.recentRuns.isEmpty {
            Text("No runs this week").font(.footnote).foregroundStyle(.secondary)
        } else {
            ForEach(payload.recentRuns.prefix(runLimit)) { run in
                HStack(spacing: 6) {
                    Circle().fill(statusColor(run.status)).frame(width: 7, height: 7)
                    Text(run.name).font(.caption).lineLimit(1)
                    Spacer(minLength: 0)
                    if family != .systemSmall, let started = parseDate(run.startedAt) {
                        Text(started, style: .relative).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
        }
        Spacer(minLength: 0)
        if let job = payload.upcomingJobs.first {
            HStack(spacing: 4) {
                Image(systemName: "clock").font(.caption2)
                Text(job.name).font(.caption2).lineLimit(1)
                if let next = parseDate(job.nextRunAt) {
                    Text(next, style: .relative).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .foregroundStyle(.secondary)
        }
    }
}

