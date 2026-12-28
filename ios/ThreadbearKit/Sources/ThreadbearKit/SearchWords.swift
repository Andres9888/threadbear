import Foundation

/// The words of a search and where they are in a stretch of text, as the
/// website and phone:search have them (web/src/open-at.ts,
/// runner/src/search-line.ts): runs of letters and digits in any script,
/// matched whole, the last one as the beginning of a word. Read a code point
/// at a time, as an accent of its own isn't part of the word there.
public struct SearchWords: Sendable, Equatable {
    /// Lowercased, 16 at most, as the search itself takes.
    let words: [String]

    public init(_ text: String) {
        let text = text.lowercased()
        words = Self.runs(in: text).prefix(16).map { String(text[$0.word]) }
    }

    /// Whether every one of them is in a text, in any order.
    func areIn(_ text: String) -> Bool {
        guard let start = words.last else { return false }
        let text = text.lowercased()
        let has = Set(Self.runs(in: text).map { String(text[$0.word]) })
        return words.dropLast().allSatisfy(has.contains) && has.contains { Self.begins($0, start) }
    }

    /// Where they are in a text, to mark: each word with the accents of its
    /// own after it.
    public func spans(in text: String) -> [Range<String.Index>] {
        Self.runs(in: text).filter { has(text[$0.word].lowercased()) }.map(\.drawn)
    }

    /// The most of a line kept before its first marked word, which would
    /// otherwise be past two rows of a narrow phone.
    private static let lead = 26

    /// A search's line (`SearchHit.line`) from a little before the first of
    /// its words, cut at a space.
    public func near(_ line: String) -> String {
        guard let at = spans(in: line).first?.lowerBound,
              let from = line.index(at, offsetBy: -Self.lead, limitedBy: line.startIndex), from > line.startIndex,
              let space = line[from..<at].firstIndex(of: " ") else { return line }
        return "…" + line[line.index(after: space)...]
    }

    /// One word of a text, lowercased.
    func has(_ word: String) -> Bool {
        guard let start = words.last else { return false }
        return words.dropLast().contains(word) || Self.begins(word, start)
    }

    private static func begins(_ word: String, _ start: String) -> Bool { word.unicodeScalars.starts(with: start.unicodeScalars) }

    /// A text's words, and each with the accents after it. `accentsJoin`: an
    /// accent carries its word on rather than ending it.
    static func runs(in text: String, accentsJoin: Bool = false) -> [(word: Range<String.Index>, drawn: Range<String.Index>)] {
        let scalars = text.unicodeScalars
        var out: [(word: Range<String.Index>, drawn: Range<String.Index>)] = []
        var at = scalars.startIndex
        while at < scalars.endIndex {
            guard scalars[at].isWord else {
                at = scalars.index(after: at)
                continue
            }
            let from = at
            while at < scalars.endIndex, scalars[at].isWord || (accentsJoin && scalars[at].isAccent) { at = scalars.index(after: at) }
            let end = at
            while at < scalars.endIndex, scalars[at].isAccent { at = scalars.index(after: at) }
            out.append((from..<end, from..<at))
        }
        return out
    }
}

private extension Unicode.Scalar {
    var isWord: Bool {
        switch properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter, .decimalNumber, .letterNumber, .otherNumber: true
        default: false
        }
    }

    var isAccent: Bool {
        switch properties.generalCategory {
        case .nonspacingMark, .spacingMark, .enclosingMark: true
        default: false
        }
    }
}

/// What's typed in the search box, read once for all the threads.
public struct SearchQuery: Sendable, Equatable {
    public let text: String
    /// Its words as phone:search has them, to find in what was said.
    public let words: SearchWords
    /// And without their accents, to find in a thread's name.
    private let plain: SearchWords
    /// One word and nothing else, which looking for the whole text finds.
    private let isOneWord: Bool

    private static let loose: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

    public init(_ typed: String) {
        text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        words = SearchWords(text)
        let folded = Self.folded(text)
        plain = SearchWords(folded)
        isOneWord = plain.words.first == folded
    }

    private static func folded(_ text: String) -> String { text.folding(options: loose, locale: nil) }

    /// Part of the title or the last reply, as on the Mac, the librarian's
    /// search words ("dentist" for a wisdom tooth appointment), or the
    /// project or folder, which on the phone's narrow rows is often all you
    /// can remember a thread by. Or all its words apart, as phone:search
    /// finds one by name (namedFor in convex/phone.ts), so its answer never
    /// adds a row among these.
    public func matches(_ thread: PhoneThread) -> Bool {
        guard !text.isEmpty else { return true }
        let own = [thread.title, thread.preview, thread.keywords ?? ""]
        if (own + [thread.placeText]).contains(where: { $0.range(of: text, options: Self.loose) != nil }) { return true }
        return !isOneWord && plain.areIn(Self.folded(own.joined(separator: " ")))
    }

    /// Where a title has what was searched for, to mark: as `matches` finds it.
    public func spans(inTitle title: String) -> [Range<String.Index>] {
        guard !text.isEmpty else { return [] }
        var out: [Range<String.Index>] = []
        var from = title.startIndex
        while let found = title.range(of: text, options: Self.loose, range: from..<title.endIndex), !found.isEmpty {
            out.append(found)
            from = found.upperBound
        }
        guard out.isEmpty else { return out }
        return SearchWords.runs(in: title, accentsJoin: true).map(\.drawn).filter { plain.has(Self.folded(String(title[$0]))) }
    }
}

/// Where the words searched for are in a thread, when it's a message that has
/// them (backend API 185): its number, a line of it, who said it and when.
public struct SearchHit: Decodable, Sendable, Hashable {
    public enum Speaker: String, Decodable, Sendable { case you, agent, tool }
    public var seq: Int
    public var line: String
    /// Nil when it isn't said, or by somebody this build doesn't know.
    public var who: Speaker?
    public var at: Date?

    public init(seq: Int, line: String, who: Speaker? = nil, at: Date? = nil) {
        self.seq = seq
        self.line = line
        self.who = who
        self.at = at
    }

    private enum CodingKeys: String, CodingKey { case seq, line, who, at }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let seq = try c.decode(Double.self, forKey: .seq).wholeCount() else {
            throw DecodingError.dataCorruptedError(forKey: .seq, in: c, debugDescription: "Not a message's number")
        }
        self.seq = seq
        line = try c.decode(String.self, forKey: .line)
        who = try? c.decode(Speaker.self, forKey: .who)
        at = (try? c.decode(String.self, forKey: .at)).flatMap(ISODate.parse)
    }
}

/// One of phone:search's threads: the row, and where the words are in it. A
/// `hit` that can't be read costs only the line, never the thread.
public struct FoundThread: Decodable, Sendable, Equatable {
    public var thread: PhoneThread
    public var hit: SearchHit?

    public init(_ thread: PhoneThread, hit: SearchHit? = nil) {
        self.thread = thread
        self.hit = hit
    }

    private enum CodingKeys: String, CodingKey { case hit }

    public init(from decoder: Decoder) throws {
        thread = try PhoneThread(from: decoder)
        hit = try? decoder.container(keyedBy: CodingKeys.self).decode(SearchHit.self, forKey: .hit)
    }
}
