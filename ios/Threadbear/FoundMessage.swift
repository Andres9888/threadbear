import SwiftUI
import ThreadbearKit

/// A message to open a thread at, from Inside threads.
struct FoundMessage: Hashable {
    var seq: Int
    var words: SearchWords
}

/// The message a thread was opened at, for its row to mark and to say where
/// it is. The mark never moves the view: getting there is ThreadView's, once
/// (Arrival).
@Observable final class FoundPlace {
    let seq: Int
    let words: SearchWords
    /// The wash behind it as the thread gets there, before it fades to the bar.
    var isLit = false
    /// Goes up as the thread gets there, for VoiceOver to go there too.
    var arrivals = 0
    /// Its row in the transcript, and the lines in it with the words, top down.
    @ObservationIgnored var row: CGRect?
    @ObservationIgnored var lines: [UUID: CGFloat] = [:]
    @ObservationIgnored var scroll: ScrollGeometry?

    init(_ message: FoundMessage) {
        seq = message.seq
        words = message.words
    }

    /// Where to scroll for its first marked line to be a third of the way
    /// down, clear of the bar at the top and the reply box. Nil until its row
    /// has been laid out.
    var target: CGFloat? {
        guard let row, let scroll else { return nil }
        let line = lines.values.filter { row.minY - 1 <= $0 && $0 <= row.maxY + 1 }.min() ?? row.minY
        let showing = scroll.containerSize.height
        // A short message is better seen whole, from its top.
        let y = line - row.minY < showing / 3 ? row.minY - showing / 5 : line - showing / 3
        return max(0, min(y, scroll.contentSize.height - showing))
    }
}

/// Over the top of the thread while it's looking for that message, or when it
/// can't get there.
struct ArrivalPill: View {
    var note: Arrival.Note
    var again: () -> Void
    var close: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        // At the largest sizes the button goes under the words, not beside them.
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        HStack(alignment: typeSize.isAccessibilitySize ? .top : .center, spacing: 8) {
            row {
                HStack(spacing: 8) {
                    if note == .finding { ProgressView().controlSize(.small) }
                    Text(words)
                }
                if let action {
                    Button(action, action: again).fontWeight(.semibold).buttonStyle(.borderless)
                }
            }
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .tint(.secondary)
            .accessibilityLabel("Close")
            .padding(.vertical, typeSize.isAccessibilitySize ? 0 : -8)
            .padding(.trailing, -8)
        }
        .font(.subheadline)
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .background(.regularMaterial, in: shape)
        .overlay { shape.strokeBorder(Look.tile) }
        .padding(.horizontal)
        .padding(.top, 8)
        .transition(.opacity)
        .onChange(of: words, initial: true) { UIAccessibility.post(notification: .announcement, argument: words) }
    }

    private var shape: RoundedRectangle { RoundedRectangle(cornerRadius: 20, style: .continuous) }

    private var words: String {
        switch note {
        case .finding: "Finding the message"
        case .gone: "That message isn't here any more"
        case .further: "This is further back"
        case .failed: "Couldn't load that message"
        }
    }

    private var action: String? {
        switch note {
        case .finding, .gone: nil
        case .further: "Keep looking"
        case .failed: "Try again"
        }
    }
}

/// Back down to the newest, after the thread opened at a message.
struct LatestButton: View {
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Label("Go to latest", systemImage: "arrow.down")
                .font(.subheadline.weight(.medium))
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(.regularMaterial, in: Capsule())
                .overlay { Capsule().strokeBorder(Look.tile) }
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .padding(.bottom, 10)
        .transition(.opacity)
    }
}

extension View {
    /// A row of the transcript: marked if the thread was opened at this
    /// message. `folded`: one inside a fold, which clips what's past its edges.
    func foundRow(_ seq: Int, folded: Bool = false) -> some View { modifier(FoundRow(seq: seq, folded: folded)) }

    /// A stretch of words with one searched for `part` of the way down, to
    /// scroll to. Nil: none in it.
    @ViewBuilder func foundLine(_ part: CGFloat?) -> some View {
        if let part { background { FoundLine(part: part) } } else { self }
    }
}

extension EnvironmentValues {
    /// The message the open thread was opened at.
    @Entry var found: FoundPlace?
    /// Inside that message: the words to mark.
    @Entry var foundWords: SearchWords?
}

/// Which row it is never changes while a thread's open, so neither does the branch.
private struct FoundRow: ViewModifier {
    let seq: Int
    let folded: Bool
    @Environment(\.found) private var found

    func body(content: Content) -> some View {
        if let found, found.seq == seq { content.modifier(FoundMark(found: found, folded: folded)) } else { content }
    }
}

private struct FoundMark: ViewModifier {
    let found: FoundPlace
    let folded: Bool
    @AccessibilityFocusState private var focused: Bool

    func body(content: Content) -> some View {
        content
            .environment(\.foundWords, found.words)
            .frame(maxWidth: .infinity, alignment: .leading)
            // One thing to go to, which says why, with the message inside it.
            .accessibilityElement(children: .contain)
            .accessibilityLabel("The message you searched for")
            .accessibilityFocused($focused)
            .onChange(of: found.arrivals) {
                AccessibilityNotification.Announcement("Found the message").post()
                focused = true
            }
            .padding(.leading, folded ? 10 : 0)
            .background(alignment: .leading) {
                // Past the row's edges, so the words don't touch the colour.
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Look.found).opacity(found.isLit ? 0.14 : 0)
                    Capsule().fill(Look.found).frame(width: 3)
                }
                .padding(.horizontal, folded ? 0 : -10)
                .padding(.vertical, folded ? -2 : -5)
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Transcript.space)) } action: { found.row = $0 }
            .onDisappear { found.row = nil }
    }
}

private struct FoundLine: View {
    let part: CGFloat
    @State private var id = UUID()
    @Environment(\.found) private var found

    var body: some View {
        Color.clear
            .onGeometryChange(for: CGFloat.self) { proxy in
                let frame = proxy.frame(in: .named(Transcript.space))
                return frame.minY + frame.height * part
            } action: { found?.lines[id] = $0 }
            .onDisappear { found?.lines[id] = nil }
    }
}

/// The thread's scrolled content, which places in it are measured in.
enum Transcript { static let space = "transcript" }

extension SearchWords {
    /// How far through a text the first of them is, from 0 to 1.
    func part(of text: String) -> CGFloat? {
        guard let first = spans(in: text).first else { return nil }
        return CGFloat(text.distance(from: text.startIndex, to: first.lowerBound)) / CGFloat(text.count)
    }

    /// The same down a block of code, whose lines don't wrap.
    func part(ofLinesIn code: String) -> CGFloat? {
        guard let first = spans(in: code).first else { return nil }
        let line = { (text: Substring) in CGFloat(text.count { $0.isNewline }) }
        return line(code[..<first.lowerBound]) / (line(code[...]) + 1)
    }
}
