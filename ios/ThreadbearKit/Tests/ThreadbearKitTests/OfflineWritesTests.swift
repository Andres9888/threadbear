import Foundation
import Testing
@testable import ThreadbearKit

/// Without a connection the Convex client says a mutation failed, keeps it, and
/// sends it when it's back. This one does the same, so a change handed to it
/// offline goes after it was said to have failed.
private final class KeepingTransport: ConvexTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var up: Bool
    private var kept: [String] = []
    private var sent: [String] = []
    private var changed: [JSONValue] = []
    private var listeners: [AsyncStream<Bool>.Continuation] = []
    /// Keeps its answer until `answer`, whether or not the caller's given up, as the real one does.
    private let slow: Bool
    private var waiting: CheckedContinuation<Void, Never>?

    init(up: Bool = false, slow: Bool = false) { (self.up, self.slow) = (up, slow) }

    func answer() { lock.withLock { waiting?.resume(); waiting = nil } }

    /// What reached the server.
    var went: [String] { lock.withLock { sent } }

    /// The changes to a thread that did, as they were sent.
    var changes: [JSONValue] { lock.withLock { changed } }

    func connect(_ up: Bool = true) {
        lock.withLock {
            self.up = up
            if up { sent += kept; kept = [] }
            listeners.forEach { $0.yield(up) }
        }
    }

    func mutation(_ name: String, _ args: [String: JSONValue]) async throws -> Data {
        try lock.withLock {
            guard up else { kept.append(name); throw TransportError.network("channel closed") }
            sent.append(name)
            if let change = args["change"] { changed.append(change) }
        }
        if slow { await withCheckedContinuation { caller in lock.withLock { waiting = caller } } }
        return Data("\"c1\"".utf8)
    }
    func query(_ name: String, _ args: [String: JSONValue]) async throws -> Data { Data("null".utf8) }
    func subscribe(_ name: String, _ args: [String: JSONValue]) -> AsyncThrowingStream<Data, Error> { AsyncThrowingStream { _ in } }
    func connectionStates() -> AsyncStream<Bool> {
        AsyncStream { listener in lock.withLock { listeners.append(listener); listener.yield(up) } }
    }
}

@Suite struct OfflineWritesTests {
    private func backend(_ transport: KeepingTransport, wait: Duration = .seconds(5), replacing old: ConvexBackend? = nil) -> ConvexBackend {
        let made = ConvexBackend(transport: transport, token: "t", replacing: old)
        made.client.wait = wait
        return made
    }
    private let shortly = Duration.milliseconds(100)

    @Test func goesOnceAfterABlip() async throws {
        let transport = KeepingTransport(), backend = backend(transport)
        async let id = backend.send(threadId: "a", text: "hello")
        try await Task.sleep(for: shortly)
        #expect(transport.went == [])
        transport.connect()
        #expect(try await id == "c1")
        transport.connect(false); transport.connect()
        #expect(transport.went == ["phone:send"])
    }

    /// Every kind of change, in and out of PendingCommands: each says it
    /// failed rather than hanging, and stays failed.
    @Test func neverGoesOnceSaidToHaveFailed() async throws {
        let transport = KeepingTransport(), backend = backend(transport, wait: shortly)
        let changes: [@Sendable () async throws -> Void] = [
            { _ = try await backend.send(threadId: "a", text: "hello") },
            { _ = try await backend.cancel("c") },
            { _ = try await backend.prStates(threadId: "a", urls: []) },
            { try await backend.setNotifications(apnsToken: "p", notify: .off) },
            { try await backend.setRunnerOrder(["r"]) },
            { _ = try await backend.setStarredModels(["m"]) },
            { _ = try await backend.setUserPrefs(UserPrefsPatch(accent: "blue")) },
            { _ = try await backend.setProfilePicture(nil) },
            { _ = try await backend.createTask(runnerId: "r", title: "Milk", projectIds: [], details: nil, threadId: nil) },
            { _ = try await backend.createTask(runnerId: "r", task: NewTask(title: "Milk", projectIds: [], tags: [], autoFields: [])) },
            { try await backend.commentTask(runnerId: "r", taskId: "t", body: "Oat") },
            { _ = try await backend.setTaskState(runnerId: "r", taskId: "t", rev: 1, done: true) },
            { _ = try await backend.updateTask(runnerId: "r", taskId: "t", rev: 1, edits: []) },
            { _ = try await backend.resolveArtifactAccessRequest(id: "q", makePublic: false, expectedUpdatedAt: nil) },
        ]
        for change in changes { await #expect(throws: TransportError.noConnection) { try await change() } }
        #expect(TransportError.noConnection.localizedDescription == "The phone couldn't reach Threadbear's server. Try again.")
        transport.connect()
        #expect(transport.went == [])
        _ = try await backend.send(threadId: "a", text: "hello")
        #expect(transport.went == ["phone:send"])
    }

    @Test func goesOnTheClientThatReplacedItsOwn() async throws {
        let old = KeepingTransport(), new = KeepingTransport(), first = backend(old)
        async let id = first.send(threadId: "a", text: "hello")
        try await Task.sleep(for: shortly)
        _ = backend(new, replacing: first)
        new.connect()
        #expect(try await id == "c1")
        old.connect()
        #expect(old.went == [])
        #expect(new.went == ["phone:send"])
    }

    @Test func anotherPairingNeverGetsIt() async throws {
        let old = KeepingTransport(), other = KeepingTransport(up: true), first = backend(old)
        let send = Task { try await first.send(threadId: "a", text: "hello") }
        try await Task.sleep(for: shortly)
        first.retire()
        _ = backend(other)
        old.connect()
        await #expect(throws: TransportError.noConnection) { try await send.value }
        #expect(old.went + other.went == [])
    }

    /// One queued behind another can still be waiting when the control says
    /// it couldn't reach the server.
    @Test @MainActor func neverGoesOnceItsControlTimedOut() async throws {
        #expect(PairingClient(KeepingTransport()).wait < .seconds(PendingCommand.deadlineSeconds))
        let transport = KeepingTransport(), backend = backend(transport, wait: .seconds(60)), commands = PendingCommands()
        commands.deadline = 0.1
        commands.use(backend)
        commands.start(.archive("a"), send: { try await $0.update(threadId: "a", change: .archive) })
        for _ in 0..<250 where !commands[.archive("a")].isFailed { try await Task.sleep(for: .milliseconds(20)) }
        #expect(commands[.archive("a")].failure("") == PendingCommand.outOfReach)
        transport.connect()
        try await Task.sleep(for: shortly)
        #expect(transport.went == [])
    }

    /// Letting go of one that hasn't gone would stop it, so the next waits for it.
    @Test @MainActor func aSettingTappedWhileTheLastIsSendingDoesNothing() async throws {
        let transport = KeepingTransport(), backend = backend(transport), commands = PendingCommands()
        let login = ThreadSettingsChange(accountId: "codex-1"), model = ThreadSettingsChange(model: .set("opus"))
        commands.use(backend)
        #expect(commands.changeSettings("a", login))
        #expect(!commands.changeSettings("a", model))
        #expect(commands.settings["a"] == [login])
        transport.connect()
        for _ in 0..<250 where commands[.settings("a")].id == nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(transport.changes == [login.json])
        // Convex has it: the next goes on its own, shown on top of it.
        #expect(commands.changeSettings("a", model))
        #expect(commands.settings["a"] == [login, model])
        for _ in 0..<250 where commands[.settings("a")].id == nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(transport.changes == [login.json, model.json])
    }

    @Test @MainActor func aSettingThatFailedIsNoLongerShownAndTheNextGoes() async throws {
        let transport = KeepingTransport(), backend = backend(transport, wait: shortly), commands = PendingCommands()
        let login = ThreadSettingsChange(accountId: "codex-1"), model = ThreadSettingsChange(model: .set("opus"))
        var said: String?
        commands.use(backend)
        commands.changeSettings("a", login) { said = $0.failure("") }
        for _ in 0..<250 where said == nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(said == PendingCommand.outOfReach)
        #expect(commands.settings["a"] == nil)
        transport.connect()
        #expect(commands.changeSettings("a", model))
        #expect(commands.settings["a"] == [model])
        for _ in 0..<250 where commands[.settings("a")].id == nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(transport.changes == [model.json])
    }

    @Test func aPreferenceChangedAgainKeepsTheNewestAndGoesBackToTheFirst() {
        var unsaved = UnsavedUserPrefs(UserPrefsPatch(recentSlash: ["plan"], accent: "blue"), baseline: UserPrefsPatch(recentSlash: [], accent: "red"))
        unsaved.add(UnsavedUserPrefs(UserPrefsPatch(accent: "green"), baseline: UserPrefsPatch(accent: "blue")))
        #expect(unsaved.patch == UserPrefsPatch(recentSlash: ["plan"], accent: "green"))
        #expect(unsaved.baseline == UserPrefsPatch(recentSlash: [], accent: "red"))
    }

    /// One the server had already is heard, however late it answers.
    @Test @MainActor func anAnswerAfterTheTimeOutIsStillHeard() async throws {
        let transport = KeepingTransport(up: true, slow: true), backend = backend(transport), commands = PendingCommands()
        commands.deadline = 1
        commands.use(backend)
        commands.start(.archive("a"), send: { try await $0.update(threadId: "a", change: .archive) })
        for _ in 0..<250 where !commands[.archive("a")].isTimedOut { try await Task.sleep(for: .milliseconds(20)) }
        #expect(commands[.archive("a")] == .timedOut(id: nil, taken: false))
        transport.answer()
        for _ in 0..<250 where commands[.archive("a")].id == nil { try await Task.sleep(for: .milliseconds(20)) }
        #expect(commands[.archive("a")].id == "c1")
        #expect(transport.went == ["phone:update"])
    }

    @Test func aReadMarkGoesAgainOnlyForWantOfAConnection() {
        var gate = MarkSeenGate()
        let unread = PhoneThread(threadId: "a", title: "Unread", needsYou: false, unread: true, lastActivityAt: .now)
        func ask() -> Bool { gate.shouldSend(for: unread) }
        #expect(ask())
        gate.failed(TransportError.server("No"))
        #expect(!ask())
        gate.failed(TransportError.noConnection)
        #expect(ask())
        #expect(!ask())
    }
}
