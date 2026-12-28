import SwiftUI
import ThreadbearKit

/// Where the rows of an open thread are, the one he's reading (ReadingPlace),
/// and the app's own scrolling. Nothing's drawn from it, so a scroll redraws
/// nothing.
final class RowPlaces {
    /// The rows as last drawn, and where each starts.
    var items: [ThreadItem] = []
    var tops: [Int: Double] = [:]
    var scroll: ScrollGeometry?
    var place = ReadingPlace()
    /// Where the app last asked the list to go, until it's there: any other
    /// move is his.
    var asked: CGFloat?
    /// The app's own scrolling: to a found message, or putting the row he's
    /// reading back. One at a time.
    private(set) var move: Task<Bool, Never>?

    var from: CGFloat { scroll.map { $0.contentOffset.y + $0.contentInsets.top } ?? 0 }

    /// Runs `job` as the app's scrolling, in place of what was. True if it got there.
    @discardableResult
    func start(_ job: @escaping () async -> Bool) -> Task<Bool, Never> {
        move?.cancel()
        let new = Task {
            let there = await job()
            if !Task.isCancelled { move = nil }
            return there
        }
        move = new
        return new
    }

    /// He's moved, or done something else himself.
    func stop() {
        move?.cancel()
        move = nil
        place.forget()
    }

    func notePlace() {
        guard let scroll else { return }
        place.note(items, tops: tops, from: from, showing: scroll.containerSize.height)
    }

    /// Where to scroll to put that row back.
    var target: Double? {
        guard let scroll else { return nil }
        return place.target(items, tops: tops, height: scroll.contentSize.height, showing: scroll.containerSize.height)
    }

    /// Whether the list is now where the app asked for, or as far as it goes.
    func isAsked() -> Bool {
        guard let asked, let scroll else { return false }
        guard abs(from - min(asked, max(0, scroll.contentSize.height - scroll.containerSize.height))) < 1 else { return false }
        self.asked = nil
        return true
    }
}

extension View {
    func rowTop(_ id: Int, in rows: RowPlaces) -> some View {
        onGeometryChange(for: Double.self) { $0.frame(in: .named(Transcript.space)).minY } action: { rows.tops[id] = $0 }
            .onDisappear { rows.tops[id] = nil }
    }
}
