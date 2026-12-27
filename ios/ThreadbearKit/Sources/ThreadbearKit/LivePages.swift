import Foundation

/// A page on the Live pages page (`phone:livePages`, API 188): one with a web copy.
public struct PhoneLivePage: Codable, Sendable, Hashable, Identifiable {
    public var url: String
    public var title: String
    /// "private" or "public". Anything newer counts as private.
    public var visibility: String
    public var hasTables: Bool
    public var updatedAt: Double
    /// The project it's under on the Mac (API 190).
    public var project: String?

    public init(url: String, title: String, visibility: String = "private", hasTables: Bool = false, updatedAt: Double, project: String? = nil) {
        self.url = url
        self.title = title
        self.visibility = visibility
        self.hasTables = hasTables
        self.updatedAt = updatedAt
        self.project = project
    }

    public var id: String { url }
    public var isShared: Bool { visibility == "public" }
    public var name: String { title.isEmpty ? "Live page" : title }
    /// Only a web address goes to Safari or the share sheet.
    public var link: URL? { URL(string: url).flatMap { $0.scheme == "https" ? $0 : nil } }
    public var slug: String { url.split(separator: "/").last.map(String.init) ?? "" }
    public var date: Date { Date(timeIntervalSince1970: updatedAt / 1000) }
    /// The line under the title, after its project.
    public var detail: String { (isShared ? "Shared" : "Private") + (hasTables ? " · Saves data" : "") }

    /// The ones whose title holds every word typed, in the order they came.
    public static func matching(_ query: String, in pages: [PhoneLivePage]) -> [PhoneLivePage] {
        let words = query.split(whereSeparator: \.isWhitespace)
        return pages.filter { page in words.allSatisfy { page.name.localizedStandardContains($0) } }
    }
}

/// A page's HTML, or where to fetch it (`phone:livePage`).
public struct LivePageBody: Codable, Sendable, Equatable {
    public var html: String?
    public var download: String?

    public init(html: String? = nil, download: String? = nil) {
        self.html = html
        self.download = download
    }
}
