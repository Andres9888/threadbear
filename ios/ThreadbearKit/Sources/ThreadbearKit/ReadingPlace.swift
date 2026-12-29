/// The row of the transcript Mike's reading, and how far down the screen it
/// is. When anything above it changes (a turn folds, what came while the phone
/// was away goes in), that row goes back there, or the row that has its
/// message now. It's his place until he moves (`forget`): a change that can't
/// put it back, as the thread is too short for a moment, leaves it to the next.
public struct ReadingPlace: Sendable, Equatable {
    /// The row's id, and a message in it to find it by once it has folded.
    private struct Row: Equatable {
        var id: Int, seq: Int, down: Double
    }

    private var row: Row?

    public init() {}

    public var isKnown: Bool { row != nil }

    /// He scrolled, or did something else himself.
    public mutating func forget() { row = nil }

    /// Something's about to change. Of these rows, top down, the one he's
    /// reading is the first that starts in the upper half of the screen, or
    /// else the one across its top. `tops`: where each starts by its id,
    /// `from` and `showing`: what of that is on screen.
    public mutating func note(_ items: [ThreadItem], tops: [Int: Double], from: Double, showing: Double) {
        guard row == nil else { return }
        for item in items {
            guard let seq = item.firstSeq, let top = tops[item.id] else { continue }
            let down = top - from
            guard down < showing / 2 else { return }
            row = Row(id: item.id, seq: seq, down: down)
            if down >= 0 { return }
        }
    }

    /// Where to scroll for it to be where it was, in a thread this tall. Nil
    /// until it's been laid out. A line it has folded into, when it began
    /// above the screen, shows from its own start.
    public func target(_ items: [ThreadItem], tops: [Int: Double], height: Double, showing: Double) -> Double? {
        guard let row, let now = items.first(where: { $0.id == row.id }) ?? items.first(where: { $0.holds(row.seq) }), let top = tops[now.id] else { return nil }
        return max(0, min(top - (now.id == row.id ? row.down : max(0, row.down)), height - showing))
    }
}

private extension ThreadItem {
    /// The first message in it; none for a gap.
    var firstSeq: Int? {
        switch self {
        case let .message(m), let .note(m), let .reply(m): m.seq
        case let .tools(run): run.first?.seq
        case let .worked(worked): worked.items.lazy.compactMap(\.firstSeq).first
        case .gap: nil
        }
    }
}
