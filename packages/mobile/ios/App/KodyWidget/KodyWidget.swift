import SwiftUI
import WidgetKit

// Home Screen widget: the workspace's recent runs and next scheduled job,
// fetched from `GET /mobile/widget` with the read-only token the app stored.

struct KodyEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

struct KodyProvider: TimelineProvider {
    func placeholder(in context: Context) -> KodyEntry {
        KodyEntry(date: .now, state: .loaded(.sample))
    }

    func getSnapshot(in context: Context, completion: @escaping (KodyEntry) -> Void) {
        if context.isPreview {
            completion(placeholder(in: context))
            return
        }
        Task { completion(KodyEntry(date: .now, state: await loadWidgetState())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<KodyEntry>) -> Void) {
        Task {
            let state = await loadWidgetState()
            // Retry sooner after a failure; WidgetKit still budgets refreshes.
            var retry: TimeInterval = 15 * 60
            if case .failed = state { retry = 5 * 60 }
            completion(Timeline(entries: [KodyEntry(date: .now, state: state)], policy: .after(.now.addingTimeInterval(retry))))
        }
    }
}

struct KodyActivityWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KodyActivity", provider: KodyProvider()) { entry in
            KodyWidgetEntryView(entry: entry)
        }
        .configurationDisplayName("Kody activity")
        .description("Recent runs and the next scheduled job.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct KodyWidgetBundle: WidgetBundle {
    var body: some Widget {
        KodyActivityWidget()
    }
}

struct KodyWidgetEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: KodyEntry

    var body: some View {
        KodyWidgetView(family: family, state: entry.state)
            .containerBackground(.fill.tertiary, for: .widget)
    }
}
