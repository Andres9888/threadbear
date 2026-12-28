/// The row of the transcript Mike's reading, and how far down the screen it
/// is, to put it back there when rows above it fold away or it's folded into
/// "Worked for…" itself.
public struct RowRead: Sendable, Equatable {
    public let id: Int
    /// A message in it, which it's found by after.
    public let seq: Int
    public let down: Double

    /// Of the rows with these ids (`ThreadItem.id`), top down: the first that
    /// starts in the upper half of the screen, or else the one across its top.
    /// `tops`: where each starts, `from` and `showing`: what of that is on screen.
    public init?(_ ids: [Int], tops: [Int: Double], from: Double, showing: Double) {
        let rows = ids.compactMap { id in ThreadItem.seq(ofRow: id).flatMap { seq in tops[id].map { (id: id, seq: seq, top: $0) } } }
        let starting = rows.first { $0.top >= from && $0.top < from + showing / 2 }
        guard let row = starting ?? rows.last(where: { $0.top < from }) else { return nil }
        id = row.id
        seq = row.seq
        down = row.top - from
    }

    /// Where to scroll for the row that has its message now, with this id and
    /// starting at `top`, to be where it was. Another row than it was, for one
    /// that began above the screen, shows from its own start.
    public func target(_ row: Int, top: Double) -> Double { max(0, top - (row == id ? down : max(0, down))) }
}

extension ThreadItem {
    /// A message in the row with this id. Nil for a gap, which has none.
    static func seq(ofRow id: Int) -> Int? { id >= 0 ? id : id > -1_000_000_000 ? -id - 1 : nil }
}
