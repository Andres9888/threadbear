import SwiftUI
import ThreadbearKit

/// Where each row of an open thread starts, and what of it is on screen, for
/// the one being read to be put back (RowRead). Nothing's drawn from it, so
/// a scroll redraws nothing.
final class RowPlaces {
    var tops: [Int: Double] = [:]
    var scroll: ScrollGeometry?

    /// Which of these rows he's reading.
    func read(_ ids: [Int]) -> RowRead? {
        guard let scroll else { return nil }
        return RowRead(ids, tops: tops, from: scroll.contentOffset.y + scroll.contentInsets.top, showing: scroll.containerSize.height)
    }
}

extension View {
    func rowTop(_ id: Int, in rows: RowPlaces) -> some View {
        onGeometryChange(for: Double.self) { $0.frame(in: .named(Transcript.space)).minY } action: { rows.tops[id] = $0 }
            .onDisappear { rows.tops[id] = nil }
    }
}
