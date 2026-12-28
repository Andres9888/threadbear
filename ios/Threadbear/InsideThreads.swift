import SwiftUI
import ThreadbearKit

/// Keeps the asker up to date with what's typed, the threads the lists have
/// and the connection.
struct AsksThreads: ViewModifier {
    var asker: ThreadAsker
    /// What's searched for, or nothing.
    var words: String
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .onChange(of: words, initial: true) {
                asker.send = { [model] in try await model.search($0) }
                asker.change { $0.want(model.canSearchThreads ? words : "", now: $1) }
            }
            .onChange(of: model.canSearchThreads) { _, can in asker.change { $0.want(can ? words : "", now: $1) } }
            .onChange(of: model.listedThreads, initial: true) { _, ids in asker.change { $0.lists(ids, now: $1) } }
            .onChange(of: model.connected, initial: true) { _, on in asker.change { $0.connected(on, now: $1) } }
            .onChange(of: model.connection) { asker.change { $0.reconnected(now: $1) } }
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
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if !found.isEmpty || ask.asking {
            Section {
                if let trouble = ask.trouble {
                    let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                    row {
                        HStack(spacing: 8) {
                            Image(systemName: trouble == .offline ? "wifi.slash" : "exclamationmark.circle").imageScale(.small)
                            Text(trouble.text)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if trouble == .failed {
                            Button("Try again", action: retry).buttonStyle(.borderless).foregroundStyle(Color.accentColor)
                        }
                    }
                    .modifier(SearchNote())
                } else if ask.asking, found.isEmpty {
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
                        Text(RelativeTime.short(at, now: model.now)).font(.footnote).monospacedDigit().foregroundStyle(Look.faint).fixedSize()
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

extension Text {
    /// With the words searched for in the found colour, or as it is.
    init(_ text: String, marking words: SearchWords?) {
        if let words { self.init(AttributedString(text).marking(words)) } else { self.init(verbatim: text) }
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
