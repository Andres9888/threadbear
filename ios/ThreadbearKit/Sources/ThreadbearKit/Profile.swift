import Foundation

/// Whose Threadbear it is (`phone:profile`, backend API 193). The Mac fills
/// both in the first time it can, and the picture can be changed on a phone.
public struct PhoneProfile: Codable, Sendable, Equatable {
    public var name: String?
    /// Where the picture is in the backend's file storage. A changed picture
    /// is a new file, so a new address.
    public var picture: URL?

    public init(name: String? = nil, picture: URL? = nil) {
        self.name = name
        self.picture = picture
    }

    /// What stands in for a picture: the name's first letter, or nil with no name.
    public var letter: String? {
        name?.first { $0.isLetter || $0.isNumber }.map { String($0).uppercased() }
    }
}
