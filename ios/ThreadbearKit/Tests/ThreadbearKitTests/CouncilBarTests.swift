import Foundation
import Testing
@testable import ThreadbearKit

/// A running council's stage bar, read from the thread row (Mike, 20 Dec 2026).
@Suite struct CouncilBarTests {
    let json = #"{"stage":"measuring","startedAt":"2026-12-20T10:00:00.000Z","canFinish":true,"models":[{"name":"Grok","status":"Grok running Evidence 1","pose":"measuring","active":true},{"name":"Codex","status":"Codex dropped out","out":true},{"name":7,"pose":3}],"later":1}"#

    @Test func readsLenientlyAndLightsTheStage() throws {
        let bar = try JSONDecoder().decode(PhoneCouncil.self, from: Data(json.utf8))
        #expect(bar.marks == [.done, .now, .ahead, .ahead])
        #expect(bar.canFinish && !bar.finishing)
        #expect(bar.models.map(\.status) == ["Grok running Evidence 1", "Codex dropped out", ""])
        #expect(bar.models[0].active && bar.models[1].out)
        #expect(bar.models.map(\.pose) == ["measuring", nil, nil])
        #expect(PhoneCouncil(stage: "answer", startedAt: "").marks == [.ahead, .ahead, .ahead, .ahead])
        #expect(PhoneCouncil(stage: "attacks", startedAt: "", round: 3).label(2) == "Attacks (round 3)")
    }

    @Test func minutesSoFarAndPresses() throws {
        let bar = try JSONDecoder().decode(PhoneCouncil.self, from: Data(json.utf8))
        let start = try #require(ISODate.parse(bar.startedAt))
        #expect(bar.soFar(now: start.addingTimeInterval(5)) == "1 min so far")
        #expect(bar.soFar(now: start.addingTimeInterval(16 * 60)) == "16 min so far")
        #expect(bar.soFar(now: start.addingTimeInterval(75 * 60)) == "1 h 15 min so far")
        #expect(bar.pendingWords(.stop) == "Stopping…")
        #expect(bar.pendingWords(nil) == nil)
        #expect(!PhoneCouncil.taken(.finish, by: bar))
        var finishing = bar
        finishing.finishing = true
        #expect(PhoneCouncil.taken(.finish, by: finishing))
        #expect(PhoneCouncil.taken(.stop, by: nil))
        #expect(PhoneCouncil.Press.finish.command == "/council finish")
    }

    // The bears on the message box (Mike, 25 Dec 2026).

    @Test func eachModelGetsItsBearAndPose() {
        let names = ["Claude", "claude-opus", "Codex", "GPT-5", "Grok", "Gemini", "OpenCode", "Llama", ""]
        #expect(names.map(PhoneCouncil.Bear.init(name:)) == [.claude, .claude, .codex, .codex, .grok, .gemini, .opencode, .plain, .plain])
        typealias Model = PhoneCouncil.Model
        #expect(Model(name: "Grok", status: "", pose: "holding").shownPose == .holding)
        // An older runner, or a pose from a newer one.
        #expect(Model(name: "Grok", status: "", out: true).shownPose == .asleep)
        #expect(Model(name: "Grok", status: "", active: true).shownPose == .writing)
        #expect(Model(name: "Grok", status: "", pose: "dancing").shownPose == .sitting)
        #expect(CouncilMotion.picture(.arguing) == .sitting)
        #expect(PhoneCouncil.Picture.talking.file(.codex) == "council_codex_talking")
    }

    @Test func captionLeavesOutTheName() {
        typealias Model = PhoneCouncil.Model
        #expect(Model(name: "Grok", status: "Grok running Evidence 1").caption == "running Evidence 1")
        #expect(Model(name: "Grok", status: "Grokking it").caption == "Grokking it")
        #expect(Model(name: "Grok", status: "dropped out").caption == "dropped out")
        #expect(Model(name: "Grok", status: "Grok").caption == "")
        #expect(Model(name: "", status: "thinking").caption == "thinking")
    }

    @Test func theJudgeSitsThird() {
        func seats(_ models: [(String, String)]) -> [PhoneCouncil.Seat] {
            PhoneCouncil(stage: "chair", startedAt: "", models: models.map { .init(name: $0.0, status: "", pose: $0.1) }).seats
        }
        let four = seats([("Claude", "holding"), ("Codex", "sitting"), ("Gemini", "asleep"), ("Claude", "judging")])
        #expect(four.map(\.pose) == [.holding, .sitting, .judging, .asleep])
        // The seat and the judge from one lab stay two bears.
        #expect(four.map(\.id) == ["Claude#0", "Codex#0", "Claude#1", "Gemini#0"])
        #expect(seats([("Grok", "judging"), ("Codex", "sitting")]).map(\.name) == ["Codex", "Grok"])
        #expect(seats([]).isEmpty)
    }

    @Test func wideNeedsRoomForTheWords() {
        #expect(PhoneCouncil.isWide(across: 540, bears: 3))
        #expect(!PhoneCouncil.isWide(across: 539, bears: 3))
        #expect(!PhoneCouncil.isWide(across: 800, bears: 5))
        #expect(PhoneCouncil.isWide(across: 370, bears: 2) && !PhoneCouncil.isWide(across: 343, bears: 2))
        #expect(PhoneCouncil.pictureWidth(wide: true, bears: 3, box: 700) == 112 && PhoneCouncil.pictureWidth(wide: true, bears: 4, box: 900) == 104)
        #expect(PhoneCouncil.pictureWidth(wide: false, bears: 4, box: 440) == 76 && PhoneCouncil.pictureWidth(wide: false, bears: 4, box: 560) == 96)
        #expect(PhoneCouncil.stripIsOneRow(box: 560) && !PhoneCouncil.stripIsOneRow(box: 559))
    }

    @Test func arguingBearsTakeTurnsThrowing() throws {
        let poses: [PhoneCouncil.Pose] = [.arguing, .holding, .asleep, .arguing]
        // Beat 0: the first arguing bear, at the first of the others awake.
        let first = CouncilMotion(poses, at: 0.73)
        let plane = try #require(first.plane)
        #expect(plane.from == 0 && plane.to == 1)
        #expect(abs(plane.progress - 0.5) < 0.001)
        let place = plane.place(from: CGPoint(x: 0, y: 20), to: CGPoint(x: 100, y: 20))
        #expect(abs(place.at.x - 50) < 0.1 && abs(place.at.y - -17) < 0.1 && abs(place.tilt - 7) < 0.1)
        // Beat 1: the other one, whose others are 0 and 1.
        let second = CouncilMotion(poses, at: 1.5 + 0.5)
        #expect(second.plane?.from == 3 && second.plane?.to == 1)
        // The mouth goes every 0.15 s, and stops with the bubble at 1.05 s.
        #expect(CouncilMotion(poses, at: 0.05).bears[0].picture == .talking)
        #expect(CouncilMotion(poses, at: 0.2).bears[0].picture == .sitting)
        #expect(CouncilMotion(poses, at: 0.2).bears[0].bubble)
        #expect(!CouncilMotion(poses, at: 1.1).bears[0].bubble)
        #expect(CouncilMotion(poses, at: 0.3).plane == nil && CouncilMotion(poses, at: 1.1).plane == nil)
        // It lands: whoever it hit hops, on top of breathing.
        let breath = 1.1 * sin(1.9 * 1.17 + 1.7)
        #expect(abs(CouncilMotion(poses, at: 1.17).bears[1].y - (breath - 7)) < 0.01)
    }

    @Test func noPlaneWithNobodyToThrowAt() {
        for t in stride(from: 0.0, to: 6, by: 0.1) {
            #expect(CouncilMotion([.asleep, .arguing], at: t).plane == nil)
            #expect(CouncilMotion([.writing, .judging], at: t).plane == nil)
        }
        #expect(CouncilMotion([.asleep, .arguing], at: 0.05).bears[1].picture == .talking)
        #expect(CouncilMotion([], at: 3).bears.isEmpty)
    }

    @Test func hopsAndStillness() {
        // A new pose: 9 points up at the middle of 0.34 s, then only breathing.
        let breath = { (t: Double) in 1.1 * sin(1.9 * t) }
        #expect(abs(CouncilMotion([.sitting], changedAt: [10], at: 10.17).bears[0].y - (breath(10.17) - 9)) < 0.01)
        #expect(abs(CouncilMotion([.sitting], changedAt: [10], at: 10.4).bears[0].y - breath(10.4)) < 0.01)
        #expect(abs(CouncilMotion([.judging], at: 1.8).bears[0].y - (breath(1.8) - 5)) < 0.01)
        let asleep = CouncilMotion([.asleep], at: 3).bears[0]
        #expect(asleep.x == 0 && asleep.y == 0 && asleep.zs.count == 2)
        let still = CouncilMotion(still: [.arguing, .asleep, .writing])
        #expect(still.plane == nil)
        #expect(still.bears.map(\.picture) == [.sitting, .asleep, .writing])
        #expect(still.bears.allSatisfy { $0.x == 0 && $0.y == 0 && !$0.bubble && $0.zs.isEmpty })
    }
}
