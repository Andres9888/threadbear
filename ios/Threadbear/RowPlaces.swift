import SwiftUI
import ThreadbearKit

/// Where the rows of an open thread are, the one he's reading (ReadingPlace),
/// and the app's own scrolling. Nothing's drawn from it, so a scroll redraws
/// nothing.
final class RowPlaces {
    /// The rows as last drawn, how many times they have been, and where each starts.
    var items: [ThreadItem] = [] { didSet { draws += 1 } }
    private(set) var draws = 0
    var tops: [Int: Double] = [:]
    var scroll: ScrollGeometry?
    var place = ReadingPlace()
    /// Where the app has asked the list to go: any other move is his.
    var asked = AskedScrolls()
    /// The app's own scrolling: to a found message, or putting the row he's
    /// reading back. One at a time.
    private(set) var move: Task<Bool, Never>?
    /// Seeing if the list, off the end with nothing scrolling it, comes back.
    private var check: Task<Void, Never>?

    var from: CGFloat { scroll.map { $0.contentOffset.y + $0.contentInsets.top } ?? 0 }

    /// Runs `job` as the app's scrolling, in place of what was. True if it got
    /// there. What the old one asked for last may still be on its way, so
    /// that's kept until this one's over.
    @discardableResult
    func start(_ job: @escaping () async -> Bool) -> Task<Bool, Never> {
        move?.cancel()
        let new = Task {
            let there = await job()
            if !Task.isCancelled {
                move = nil
                asked.forget()
            }
            return there
        }
        move = new
        return new
    }

    /// He's moved, or done something else himself.
    func stop() {
        move?.cancel()
        move = nil
        asked.forget()
        place.forget()
    }

    /// The list left the end with nothing scrolling it (NewestFollower's
    /// `unsure`): `him` runs unless it's back there within 100 ms, counted from
    /// the last change. Every change comes here.
    func sawChange(unsure: Bool, isAtEnd: Bool, him: @escaping () -> Void) {
        guard unsure || check != nil else { return }
        check?.cancel()
        check = isAtEnd ? nil : Task {
            try? await Task.sleep(for: .milliseconds(100))
            guard !Task.isCancelled else { return }
            check = nil
            him()
        }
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
        guard let scroll else { return false }
        return asked.reached(from, height: scroll.contentSize.height, showing: scroll.containerSize.height)
    }
}

extension View {
    func rowTop(_ id: Int, in rows: RowPlaces) -> some View {
        onGeometryChange(for: Double.self) { $0.frame(in: .named(Transcript.space)).minY } action: { rows.tops[id] = $0 }
            .onDisappear { rows.tops[id] = nil }
    }
}
