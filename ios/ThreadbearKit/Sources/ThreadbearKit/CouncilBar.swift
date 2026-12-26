import Foundation

/// A running council (protocol threads.md, "A council"), as the Mac and the
/// website draw it: a bear for each model standing on the message box, and in
/// the box's top strip four dots on a line with the stage it's at lit, the
/// minutes so far, and Finish now and Stop, which send `/council finish` and
/// `/council stop` as typing them would. Mike picked the stage line on 20 Dec
/// 2026 and the bears on 25 Dec (docs/council-design/bears/README.md).
/// The thread row carries it while one runs (backend API 157), and drops it
/// once it ends. Read leniently: a part this build can't read is left out,
/// never the thread.
public struct PhoneCouncil: Codable, Sendable, Hashable {
    public var stage: String
    public var startedAt: String
    /// Only from round 3, which loops back through Measuring and Attacks.
    public var round: Double?
    /// Finish now was pressed: the chair decides on what there is.
    public var finishing: Bool
    /// Finish now would do something: before the chair, not yet pressed.
    public var canFinish: Bool
    public var models: [Model]

    public struct Model: Codable, Sendable, Hashable {
        public var name: String
        /// The runner's own short line ("Grok running Evidence 1").
        public var status: String
        public var active: Bool
        /// Dropped out, ran short or gave no reply.
        public var out: Bool
        /// What its bear is doing, as the runner names it (`Pose`). Nil from
        /// an older runner, and kept as sent when this build doesn't know it.
        public var pose: String?

        public init(name: String, status: String, pose: String? = nil, active: Bool = false, out: Bool = false) {
            self.name = name
            self.status = status
            self.pose = pose
            self.active = active
            self.out = out
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = (try? c.decodeIfPresent(String.self, forKey: .name)) ?? ""
            status = (try? c.decodeIfPresent(String.self, forKey: .status)) ?? ""
            active = (try? c.decodeIfPresent(Bool.self, forKey: .active)) ?? false
            out = (try? c.decodeIfPresent(Bool.self, forKey: .out)) ?? false
            pose = try? c.decodeIfPresent(String.self, forKey: .pose)
        }
    }

    public init(stage: String, startedAt: String, round: Double? = nil, finishing: Bool = false, canFinish: Bool = false, models: [Model] = []) {
        self.stage = stage
        self.startedAt = startedAt
        self.round = round
        self.finishing = finishing
        self.canFinish = canFinish
        self.models = models
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stage = (try? c.decodeIfPresent(String.self, forKey: .stage)) ?? ""
        startedAt = (try? c.decodeIfPresent(String.self, forKey: .startedAt)) ?? ""
        round = try? c.decodeIfPresent(Double.self, forKey: .round)
        finishing = (try? c.decodeIfPresent(Bool.self, forKey: .finishing)) ?? false
        canFinish = (try? c.decodeIfPresent(Bool.self, forKey: .canFinish)) ?? false
        models = ((try? c.decodeIfPresent(LossyList<Model>.self, forKey: .models))?.elements) ?? []
    }

    public enum Mark: Sendable, Hashable { case done, now, ahead }

    public enum Press: Sendable, Hashable {
        case finish, stop

        /// The message it sends, as typing it would.
        public var command: String { self == .finish ? "/council finish" : "/council stop" }
    }

    public static let stages: [(key: String, label: String)] = [
        ("alone", "Alone"), ("measuring", "Measuring"), ("attacks", "Attacks"), ("chair", "Chair"),
    ]
    public static let finishTip = "Stop what's still working and have the chair decide on what there is so far."
    public static let stopTip = "End the council now, with no answer."

    /// Each stage's mark, in `stages` order: a stage this build doesn't know lights none.
    public var marks: [Mark] {
        let at = Self.stages.firstIndex { $0.key == stage }
        return Self.stages.indices.map { i in
            guard let at else { return .ahead }
            return i < at ? .done : i == at ? .now : .ahead
        }
    }

    public func label(_ i: Int) -> String {
        let (key, label) = Self.stages[i]
        if key == "attacks", let round, round >= 3 { return "\(label) (round \(Int(round)))" }
        return label
    }

    /// "16 min so far".
    public func soFar(now: Date) -> String {
        guard let start = ISODate.parse(startedAt) else { return "" }
        let mins = max(1, Int(max(0, now.timeIntervalSince(start)) / 60))
        return mins < 60 ? "\(mins) min so far" : "\(mins / 60) h \(mins % 60) min so far"
    }

    /// What the bar says of a press the runner hasn't shown yet, or of
    /// Finish now once it has.
    public func pendingWords(_ pressed: Press?) -> String? {
        switch pressed {
        case .stop: "Stopping…"
        case .finish: "Finishing early…"
        case nil: finishing ? "Finishing early" : nil
        }
    }

    /// A press stands until the row shows it took: Finish now once the
    /// runner says it's finishing, Stop once the council is gone.
    public static func taken(_ pressed: Press, by council: PhoneCouncil?) -> Bool {
        guard let council else { return true }
        return pressed == .finish && council.finishing
    }
}

// MARK: - The bears

extension PhoneCouncil {
    /// Whose bear it is: the fur and the badge.
    public enum Bear: String, Sendable, Hashable, CaseIterable {
        case claude, codex, grok, gemini, opencode, plain

        public init(name: String) {
            let name = name.lowercased()
            self = if name.contains("claude") { .claude }
            else if name.contains("codex") || name.contains("gpt") { .codex }
            else if name.contains("grok") { .grok }
            else if name.contains("gemini") { .gemini }
            else if name.contains("opencode") { .opencode }
            else { .plain }
        }
    }

    public enum Pose: String, Sendable, Hashable {
        case writing, sitting, arguing, holding, measuring, judging, asleep
    }

    /// A picture of a bear. Arguing has none of its own: it goes between
    /// sitting and talking.
    public enum Picture: String, Sendable, Hashable, CaseIterable {
        case writing, sitting, talking, holding, measuring, judging, asleep

        /// Its file in the app, without the ending.
        public func file(_ bear: Bear) -> String { "council_\(bear.rawValue)_\(rawValue)" }
    }

    /// A model in its place along the message box.
    public struct Seat: Sendable, Hashable, Identifiable {
        /// Stays the same as poses change and the judge sits down: the name,
        /// and which one of that name (the judge is often a seat's lab too).
        public var id: String
        public var name: String
        public var bear: Bear
        public var pose: Pose
        /// What it's doing, without the name it starts with, which is over it.
        public var caption: String
        /// The runner's whole line, for a screen reader.
        public var status: String
    }

    /// The bears from left to right: in the order sent, but the judge third.
    public var seats: [Seat] {
        var seen: [String: Int] = [:]
        let all = models.map { model in
            let nth = seen[model.name, default: 0]
            seen[model.name] = nth + 1
            return Seat(id: "\(model.name)#\(nth)", name: model.name, bear: Bear(name: model.name), pose: model.shownPose,
                        caption: model.caption, status: model.status)
        }
        var seats = all.filter { $0.pose != .judging }
        seats.insert(contentsOf: all.filter { $0.pose == .judging }, at: min(2, seats.count))
        return seats
    }

    /// Whether each bear has its words beside it, rather than small over its
    /// head: when each has 180 or more of the width they stand across.
    public static func isWide(across width: Double, bears: Int) -> Bool {
        width / Double(max(1, bears)) >= 180
    }

    /// Whether the strip's stages, minutes and buttons share one row.
    public static func stripIsOneRow(box: Double) -> Bool { box >= 560 }

    /// How wide each bear's picture is, in a message box `box` wide.
    public static func pictureWidth(wide: Bool, bears: Int, box: Double) -> Double {
        wide ? (bears >= 4 ? 104 : 112) : (box >= 560 ? 96 : 76)
    }
}

extension PhoneCouncil.Model {
    /// The pose it's drawn in: from an older runner, or one this build
    /// doesn't know, from whether it's working or out.
    public var shownPose: PhoneCouncil.Pose {
        pose.flatMap(PhoneCouncil.Pose.init) ?? (out ? .asleep : active ? .writing : .sitting)
    }

    /// "running Evidence 1" from "Grok running Evidence 1".
    public var caption: String {
        guard !name.isEmpty, status.hasPrefix(name) else { return status }
        let rest = status.dropFirst(name.count)
        // "Grokking" isn't Grok's name.
        guard rest.first.map(\.isWhitespace) ?? true else { return status }
        return rest.trimmingCharacters(in: .whitespaces)
    }
}

/// Where the bears are at a moment, in points, the same on every app
/// (docs/council-design/bears/README.md, "Motion"). `t` is seconds on a clock
/// that keeps running.
public struct CouncilMotion: Sendable, Hashable {
    public struct Bear: Sendable, Hashable {
        public var picture: PhoneCouncil.Picture
        /// Across to the right and down.
        public var x = 0.0
        public var y = 0.0
        /// It's talking: a speech bubble by its ear.
        public var bubble = false
        /// How far up each of a sleeping bear's z's has drifted, 0 to 1.
        public var zs: [Double] = []
    }

    /// A paper plane from one bear to another, `progress` 0 to 1 of the way.
    public struct Plane: Sendable, Hashable {
        public var from: Int
        public var to: Int
        public var progress: Double

        /// Where it is between two points, up over an arc, and its tilt in
        /// degrees before it's mirrored for flying left.
        public func place(from start: CGPoint, to end: CGPoint) -> (at: CGPoint, tilt: Double) {
            let at = CGPoint(x: start.x + (end.x - start.x) * progress,
                             y: start.y + (end.y - start.y) * progress - CouncilMotion.arcHeight * sin(.pi * progress))
            return (at, -18 + 50 * progress)
        }
    }

    static let beat = 1.5
    static let talksFor = 1.05
    static let arcHeight = 37.0
    static let flight = 0.42...1.04

    public var bears: [Bear]
    public var plane: Plane?

    /// Everyone still: Reduce Motion, or the app isn't in front.
    public init(still poses: [PhoneCouncil.Pose]) {
        bears = poses.map { Bear(picture: Self.picture($0)) }
    }

    /// `changedAt` is when each bear took its pose, nil for one that sat down in it.
    public init(_ poses: [PhoneCouncil.Pose], changedAt: [Double?] = [], at t: Double) {
        self.init(still: poses)
        for (i, pose) in poses.enumerated() {
            let place = Double(i)
            switch pose {
            case .asleep:
                bears[i].zs = [0, 0.5].map { (t / 2.8 + $0).truncatingRemainder(dividingBy: 1) }
            case .writing:
                bears[i].x = 0.7 * sin(13 * t + 2 * place)
                bears[i].y = 0.9 * sin(9 * t + place)
            default:
                bears[i].y = 1.1 * sin(1.9 * t + 1.7 * place)
            }
            if pose == .judging { bears[i].y -= Self.hop(5, for: 0.2, since: t.truncatingRemainder(dividingBy: 1.7)) }
            if changedAt.indices.contains(i), let changed = changedAt[i] { bears[i].y -= Self.hop(9, for: 0.34, since: t - changed) }
        }

        let arguing = poses.indices.filter { poses[$0] == .arguing }
        guard !arguing.isEmpty else { return }
        let n = Int((t / Self.beat).rounded(.down))
        let into = t - Double(n) * Self.beat
        let speaker = arguing[n % arguing.count]
        if into < Self.talksFor {
            bears[speaker].bubble = true
            if Int(into / 0.15) % 2 == 0 { bears[speaker].picture = .talking }
        }
        let others = poses.indices.filter { $0 != speaker && poses[$0] != .asleep }
        guard !others.isEmpty else { return }
        let target = others[n % others.count]
        if Self.flight.contains(into) {
            plane = Plane(from: speaker, to: target, progress: (into - Self.flight.lowerBound) / (Self.flight.upperBound - Self.flight.lowerBound))
        }
        bears[target].y -= Self.hop(7, for: 0.26, since: into - Self.flight.upperBound)
    }

    static func picture(_ pose: PhoneCouncil.Pose) -> PhoneCouncil.Picture {
        PhoneCouncil.Picture(rawValue: pose.rawValue) ?? .sitting
    }

    /// How far up a hop `height` high is, `since` seconds after it began.
    static func hop(_ height: Double, for seconds: Double, since: Double) -> Double {
        guard since > 0, since < seconds else { return 0 }
        return height * sin(.pi * since / seconds)
    }
}
