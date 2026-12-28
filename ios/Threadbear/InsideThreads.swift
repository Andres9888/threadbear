import SwiftUI
import ThreadbearKit

/// Sends the search's question (ThreadAsk) and keeps its answer: once typing
/// pauses, and again only when the kit says so.
@Observable final class ThreadAsker {
    private(set) var ask = ThreadAsk()
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored var send: (String) async throws -> [FoundThread] = { _ in [] }

    func change(_ change: (inout ThreadAsk) -> Void) {
        let before = ask.wakeAt
        var next = ask
        change(&next)
        if next != ask { ask = next }
        guard next.wakeAt != before else { return }
        timer?.cancel()
        guard let at = next.wakeAt else { return }
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(max(0, at.timeIntervalSinceNow)))
            guard !Task.isCancelled else { return }
            self?.wake()
        }
    }

    private func wake() {
        var question: ThreadAsk.Question?
        change { question = $0.due(now: .now) }
        guard let question else { return }
        Task { [weak self, send] in
            do {
                let rows = try await send(question.text)
                self?.change { $0.answered(question, rows, now: .now) }
            } catch {
                self?.change { $0.failed(question) }
            }
        }
    }
}

/// Keeps the asker up to date with what's typed, the threads the lists have
/// and the connection.
struct AsksThreads: ViewModifier {
    var asker: ThreadAsker
    var words: String
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .onChange(of: words, initial: true) {
                asker.send = { [model] in try await model.search($0) }
                asker.change { $0.want(model.canSearchThreads ? words : "", now: .now) }
            }
            .onChange(of: model.canSearchThreads) { _, can in asker.change { $0.want(can ? words : "", now: .now) } }
            .onChange(of: model.listedThreads, initial: true) { _, ids in asker.change { $0.lists(ids, now: .now) } }
            .onChange(of: model.connected, initial: true) { _, on in asker.change { $0.connected(on, now: .now) } }
            .onChange(of: model.connection) { asker.change { $0.reconnected(now: .now) } }
    }
}

/// "Inside threads", under the threads found by name: what was said in the
/// others, or why there's nothing yet. Drawn last, so an answer coming in
/// moves nothing above it.
struct InsideThreads: View {
    var found: [FoundThread]
    var ask: ThreadAsk
    var words: SearchWords
    var retry: () -> Void
    var open: (FoundThread) -> Void

    var body: some View {
        if !found.isEmpty || ask.asking {
            Section {
                if let trouble = ask.trouble {
                    HStack(spacing: 8) {
                        Image(systemName: trouble == .offline ? "wifi.slash" : "exclamationmark.circle").imageScale(.small)
                        Text(trouble.text)
                        Spacer(minLength: 0)
                        if trouble == .failed {
                            Button("Try again", action: retry).buttonStyle(.borderless).foregroundStyle(Color.accentColor)
                        }
                    }
                    .modifier(SearchNote())
                } else if ask.found == nil {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Searching messages")
                    }
                    .modifier(SearchNote())
                }
                ForEach(found, id: \.thread.threadId) { one in
                    Button { open(one) } label: { InsideRow(found: one, words: words) }
                        .buttonStyle(.plain)
                        .listRowInsets(ThreadRow.insets)
                        .listRowSeparator(.hidden)
                }
            } header: {
                SectionHeading(title: "Inside threads", icon: "text.bubble", count: found.isEmpty ? nil : found.count)
            }
        }
    }
}

/// A quiet line under the heading, in place of rows.
private struct SearchNote: ViewModifier {
    func body(content: Content) -> some View {
        content
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .listRowInsets(ThreadRow.insets)
            .listRowSeparator(.hidden)
    }
}

/// A thread found by what was said in it: when, where, and a line of it.
private struct InsideRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    var found: FoundThread
    var words: SearchWords

    var body: some View {
        let thread = found.thread
        HStack(alignment: .top, spacing: 10) {
            ProjectTiles(projects: thread.projects ?? [], runnerId: thread.runnerId)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title).font(.body).lineLimit(1)
                    Spacer(minLength: 6)
                    if let at = found.hit?.at {
                        Text(RelativeTime.short(at, now: model.now)).font(.footnote).monospacedDigit().foregroundStyle(Look.faint)
                    }
                }
                Text([thread.placeText, model.runnerName(thread.runnerId)].compactMap { $0 }.joined(separator: " · "))
                    .lineLimit(1)
                if let line {
                    Text(line).lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                }
            }
            .font(.subheadline)
            .foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(found.hit == nil ? "" : "Opens the thread at this message")
    }

    /// Marked only when no line says why it's here: some of the words can be
    /// in its name.
    private var title: AttributedString {
        var title = AttributedString(model.title(of: found.thread))
        title.foregroundColor = .primary
        return found.hit == nil ? title.marking(words) : title
    }

    private var line: AttributedString? {
        guard let hit = found.hit else { return nil }
        var who = AttributedString()
        if let speaker = hit.who {
            who = AttributedString(speaker.label + ": ")
            who.font = .subheadline.weight(.semibold)
            who.foregroundColor = .primary
        }
        return who + AttributedString(words.near(hit.line)).marking(words)
    }
}

private extension SearchHit.Speaker {
    var label: String {
        switch self {
        case .you: "You"
        case .agent: "Agent"
        case .tool: "Tool"
        }
    }
}

extension AttributedString {
    /// With the words searched for in the found colour.
    func marking(_ words: SearchWords?) -> AttributedString {
        guard let words else { return self }
        return marking { words.spans(in: $0) }
    }

    func marking(_ spans: (String) -> [Range<String.Index>]) -> AttributedString {
        var out = self
        for span in spans(String(characters)) {
            guard let from = AttributedString.Index(span.lowerBound, within: self), let to = AttributedString.Index(span.upperBound, within: self), from < to else { continue }
            out[from..<to].backgroundColor = Look.found.opacity(0.4)
            out[from..<to].foregroundColor = .primary
        }
        return out
    }
}

extension EnvironmentValues {
    /// What's in the search box, for a row to mark in its name.
    @Entry var searched: SearchQuery?
}
