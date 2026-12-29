/// Where the app has asked the list to go and it hasn't been yet, so a move
/// there isn't taken for his. More than one: a scroll is only heard of a frame
/// or more later, by when a list still being laid out may need another.
public struct AskedScrolls: Sendable {
    private var offsets: [Double] = []

    public init() {}

    public mutating func ask(_ offset: Double) { offsets.append(offset) }

    public mutating func forget() { offsets = [] }

    /// Whether it's now at one of them, or as far as the list goes towards it.
    /// Those asked for before that one won't be heard of any more.
    public mutating func reached(_ offset: Double, height: Double, showing: Double) -> Bool {
        let end = max(0, height - showing)
        guard let at = offsets.lastIndex(where: { abs(offset - min($0, end)) < 1 }) else { return false }
        offsets.removeSubrange(...at)
        return true
    }
}
