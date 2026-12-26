import Foundation
import Testing

/// SwiftUI can resolve a light and dark colour on its render thread. The
/// app's closures belong to the main actor unless they say otherwise, and
/// Swift stops the app when one of those runs anywhere else (THREADBEAR-4K),
/// so a UIColor's closure has to be @Sendable. The compiler doesn't ask for
/// it, so this reads the app's sources, as MicTapTests does.
struct DynamicColorTests {
    @Test func everyDynamicColorResolvesOnAnyThread() throws {
        let ios = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
        // UIColor { ... } or UIColor(dynamicProvider: { ... }), but not a
        // function returning a UIColor or an extension of it.
        let provider = /(?<before>->\s*|extension\s+)?\bUIColor(?:\.init)?\s*(?:\(\s*(?:dynamicProvider:\s*)?)?\{(?<sendable>\s*@Sendable\b)?/
        var offenders: [String] = []
        var found = 0
        let files = FileManager.default.enumerator(at: ios.appending(path: "Threadbear"), includingPropertiesForKeys: nil)!
        for case let file as URL in files where file.pathExtension == "swift" {
            let text = try String(contentsOf: file, encoding: .utf8)
            for match in text.matches(of: provider) where match.before == nil {
                found += 1
                guard match.sendable == nil else { continue }
                let line = text[..<match.range.lowerBound].count { $0 == "\n" } + 1
                offenders.append("\(file.lastPathComponent):\(line)")
            }
        }
        #expect(found > 0, "Look.swift's light and dark colours should be found")
        #expect(offenders.isEmpty, "Start the colour's closure with @Sendable, so it can run off the main thread: \(offenders)")
    }
}
