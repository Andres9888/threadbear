import Foundation

/// The sample threads' search, answering as phone:search does with `why`: by
/// name, or by a message, with a line of it and where it is.
extension FakeBackend {
    public func search(_ text: String, everywhere: Bool, why: Bool) async throws -> [FoundThread] {
        if searchDelay > .zero { try await Task.sleep(for: searchDelay) }
        if searchFails { throw TransportError.server("The sample search was told to fail") }
        let query = SearchQuery(text)
        return everything().compactMap { thread, messages -> FoundThread? in
            guard everywhere || thread.archivedAt != nil else { return nil }
            let said = messages.last { query.words.areIn($0.text) } ?? messages.last { !query.words.spans(in: $0.text).isEmpty }
            guard let said, everywhere else { return query.matches(thread) ? FoundThread(thread) : nil }
            if deletesFound { delete(said.seq, in: thread.threadId) }
            return FoundThread(thread, hit: why ? Self.hit(said, query.words) : nil)
        }.sorted { $0.thread.lastActivityAt > $1.thread.lastActivityAt }
    }

    /// About as much of the message as the runner's search-line.ts keeps.
    private static func hit(_ message: PhoneMessage, _ words: SearchWords) -> SearchHit {
        let text = message.text.replacing("**", with: "").split(whereSeparator: \.isNewline).joined(separator: " ")
        let at = words.spans(in: text).first?.lowerBound ?? text.startIndex
        let from = text.index(at, offsetBy: -60, limitedBy: text.startIndex) ?? text.startIndex
        let to = text.index(at, offsetBy: 140, limitedBy: text.endIndex) ?? text.endIndex
        let line = (from > text.startIndex ? "…" : "") + text[from..<to] + (to < text.endIndex ? "…" : "")
        let who: SearchHit.Speaker? = switch message.role {
        case .user: .you
        case .assistant: .agent
        case .tool: .tool
        case .note: nil
        }
        return SearchHit(seq: message.seq, line: line, who: who, at: message.at)
    }

    /// Threads to search in (`-ThreadbearHarbour`): "lighthouse" is in one's
    /// name, in what was said in another, in an archived one, and "E4017" in
    /// what a tool did.
    static func harbourThreads(now: Date) -> [(thread: PhoneThread, messages: [PhoneMessage])] {
        let tide = [ProjectRef(id: "p_tide", title: "Tidepool")]
        let parcel = [ProjectRef(id: "p_parcel", title: "Parcel tracker")]
        func ago(_ hours: Double) -> Date { now.addingTimeInterval(-hours * 3600) }
        func said(_ lines: [(PhoneMessage.Role, Double, String)]) -> [PhoneMessage] {
            lines.enumerated().map { i, line in
                PhoneMessage(seq: i + 1, role: line.0, text: line.2, toolKind: line.0 == .tool ? "command" : nil, at: ago(line.1))
            }
        }
        return [
            (PhoneThread(threadId: "icon", title: "Draw the lighthouse icon", cwd: "~/code/tidepool", unread: true,
                         preview: "Drawn as three shapes.", lastActivityAt: ago(2), projects: tide),
             said([(.user, 3, "Draw a small icon for the map. It has to read at 16 points, so keep it to three or four shapes."),
                   (.assistant, 2, "Drawn as three shapes: the tower, the lamp and one beam. At 16 points the beam drops out, as it turned to mush at that size.")])),
            (PhoneThread(threadId: "harbour", title: "Redesign the harbour list", cwd: "~/code/tidepool",
                         preview: "It is out. The headings stay put as you scroll.", lastActivityAt: ago(96), projects: tide),
             said([(.user, 197, "The harbour list is hard to scan. Forty names in one long run, and you can't tell which are open. Can you make it easier to read?"),
                   (.tool, 196.9, "Read HarbourList.tsx"),
                   (.tool, 196.8, "Count the harbours in each region"),
                   (.assistant, 196.5, "The names are now grouped by region, with the nearest region first. Each row has the next tide on the right, so the list answers the question most people open it for.\n\nClosed harbours are dimmed and sit at the end of their region."),
                   (.user, 195, "Much better. The rows feel tall though, I only get seven on a phone."),
                   (.assistant, 194.6, "Rows are 44 points high now, down from 58, which shows ten on a phone. That is the smallest that is still comfortable to tap.\n\nI took out the second line, as it only repeated the region from the heading above it."),
                   (.user, 192, "Good. One more thing: show a small lighthouse beside the harbours that have one, so people know which entrances are lit at night."),
                   (.tool, 191.9, "Find the harbours with a light"),
                   (.tool, 191.8, "Edited HarbourRow.tsx"),
                   (.assistant, 191.4, "Added to the 17 harbours that have one. It sits after the name, in the same grey as the tide time, and a screen reader says \"Lit at night\".\n\nI left it off the search results, where there is less room. Say if you want it there too."),
                   (.user, 120, "Leave it off there. Can the region headings stick to the top while I scroll?"),
                   (.assistant, 119.5, "They stick now. The heading takes the page's background, so rows slide under it without showing through.\n\nOn a phone the search box scrolls away and the heading takes its place, which gives you one more row."),
                   (.user, 97, "Lovely, ship it."),
                   (.assistant, 96, "It is out. The list opens at your nearest region, rows are 44 points high, and the headings stay put as you scroll.")])),
            (PhoneThread(threadId: "contrast", title: "Check map contrast in dark mode", cwd: "~/code/tidepool",
                         preview: "Done. The outline is on the night map only.", lastActivityAt: ago(480), archivedAt: ago(470), projects: tide),
             said([(.user, 486, "Someone said the map is hard to read at night. Can you check every marker against the dark map?"),
                   (.tool, 485.5, "Measure each marker against the dark map"),
                   (.assistant, 485, "Four of the five markers pass. The **lighthouse** marker is the only one that fails: its pale yellow has a contrast of 2.1 against the dark sea, and it needs 3.\n\nThe others are all between 4.6 and 5.2, so they can stay as they are."),
                   (.user, 484, "What would fix it without changing the day map?"),
                   (.assistant, 483.6, "A darker outline, only at night. With a one point outline the marker reaches 4.4, and the yellow itself stays the same on both maps."),
                   (.user, 482, "Go with the outline."),
                   (.assistant, 480, "Done. The outline is on the night map only, and every marker now passes.")])),
            (PhoneThread(threadId: "import", title: "Find out why the nightly import stopped", cwd: "~/code/parcel-tracker",
                         preview: "Done, and I ran both files again.", lastActivityAt: ago(70), projects: parcel),
             said([(.user, 76, "No new parcels since Friday. The import runs at two in the morning and I think it has stopped. Can you look?"),
                   (.tool, 75.6, "List the last five import runs"),
                   (.tool, 75.5, "Search the import log for error E4017, parcel number already used"),
                   (.tool, 75.4, "Read import.ts"),
                   (.tool, 75.3, "Count the rows in Friday's file"),
                   (.assistant, 75, "It ran both nights and stopped at the same row. One parcel number is in Friday's file twice, and the import gives up on the whole file when that happens."),
                   (.user, 74, "Can it skip the bad row and carry on?"),
                   (.assistant, 71.5, "Done, and I ran Friday's and Saturday's files again.")])),
        ]
    }
}
