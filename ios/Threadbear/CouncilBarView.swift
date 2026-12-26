import SwiftUI
import ThreadbearKit

/// A running council at the top of the message box (ThreadbearKit's
/// PhoneCouncil): a bear for each model standing on the box as if it were
/// their table, and in the box's top strip the stage it's at, the minutes so
/// far, and Finish now and Stop, which send `/council finish` and `/council
/// stop` as typing them would. A press shows at once and takes no more taps
/// until the row shows it took.
struct CouncilBarView: View {
    let council: PhoneCouncil
    /// False while there's no room over the box: the strip alone.
    var showsBears = true
    /// False while the box needs the strip's room too. Nothing's drawn, but a
    /// press is still remembered for when it's back.
    var showsStrip = true
    /// Sends the press's message; false when it couldn't go.
    let send: (PhoneCouncil.Press) async -> Bool
    @State private var pressed: (press: PhoneCouncil.Press, startedAt: String)?
    /// The width inside the composer's side padding, 16 each side.
    @State private var width: CGFloat = 0
    private var box: CGFloat { width + 32 }

    private var standing: PhoneCouncil.Press? {
        guard let pressed, pressed.startedAt == council.startedAt, !PhoneCouncil.taken(pressed.press, by: council) else { return nil }
        return pressed.press
    }

    var body: some View {
        VStack(spacing: 0) {
            if showsStrip, showsBears, !council.models.isEmpty {
                CouncilBears(seats: council.seats, isWide: PhoneCouncil.isWide(across: width, bears: council.models.count), box: box)
            }
            if showsStrip {
                strip
                    .padding(.vertical, 9)
                    .overlay(alignment: .bottom) {
                        // Edge to edge: past the composer's own side padding.
                        Divider().padding(.horizontal, -16)
                    }
                    .anchorPreference(key: CouncilTable.self, value: .bounds) { $0 }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Council progress")
    }

    @ViewBuilder private var strip: some View {
        if PhoneCouncil.stripIsOneRow(box: box) {
            HStack(spacing: 16) {
                stages.frame(maxWidth: 420)
                Spacer(minLength: 0)
                soFar
                buttons
            }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                stages
                // The minutes go over the buttons when large text won't fit beside them.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        soFar.lineLimit(1)
                        Spacer(minLength: 0)
                        buttons
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        soFar
                        buttons
                    }
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        }
    }

    private var soFar: some View {
        TimelineView(.periodic(from: .now, by: 20)) { context in
            Text(council.pendingWords(standing) ?? council.soFar(now: context.date))
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            if council.canFinish || standing == .finish {
                button("Finish now", .finish, hint: PhoneCouncil.finishTip)
            }
            button("Stop", .stop, hint: PhoneCouncil.stopTip)
        }
        .fixedSize()
    }

    /// Every stage named, or only the one it's at when they don't all fit.
    private var stages: some View {
        ViewThatFits(in: .horizontal) {
            steps(namesAll: true)
            steps(namesAll: false)
        }
        .font(.caption)
    }

    private func steps(namesAll: Bool) -> some View {
        let marks = council.marks
        return HStack(spacing: 0) {
            ForEach(marks.indices, id: \.self) { i in
                if i > 0 {
                    Rectangle()
                        .fill(marks[i] == .ahead ? AnyShapeStyle(.quaternary) : AnyShapeStyle(Color.green))
                        .frame(height: 2)
                        .frame(minWidth: 6)
                        .padding(.horizontal, 5)
                }
                HStack(spacing: 4) {
                    Circle()
                        .strokeBorder(marks[i] == .ahead ? AnyShapeStyle(.tertiary) : AnyShapeStyle(marks[i] == .now ? Color.orange : Color.green), lineWidth: 2)
                        .background(Circle().fill(marks[i] == .ahead ? Color.clear : marks[i] == .now ? Color.orange : Color.green))
                        .frame(width: 10, height: 10)
                    if namesAll || marks[i] == .now {
                        Text(council.label(i))
                            .fontWeight(marks[i] == .now ? .semibold : .regular)
                            .foregroundStyle(marks[i] == .now ? AnyShapeStyle(.primary) : marks[i] == .done ? AnyShapeStyle(.secondary) : AnyShapeStyle(.tertiary))
                            .lineLimit(1)
                            .fixedSize()
                    }
                }
            }
        }
    }

    private func button(_ title: String, _ press: PhoneCouncil.Press, hint: String) -> some View {
        Button(title) {
            pressed = (press, council.startedAt)
            Task {
                if await !send(press) { pressed = nil }
            }
        }
        .font(.footnote)
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(standing != nil)
        .accessibilityHint(hint)
    }
}

/// Where the council's strip is, whose top is the message box's top edge:
/// the bears stand on it, so the box is drawn from there down.
struct CouncilTable: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

/// The message box while a council runs: a table top from the strip down,
/// and over it the thread fading out behind the bears, so words scrolling
/// past don't run through theirs.
struct CouncilTableBackground: View {
    /// How far down the box's top edge is.
    var top: CGFloat

    var body: some View {
        VStack(spacing: 0) {
            Color(.systemBackground)
                .mask {
                    VStack(spacing: 0) {
                        LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: min(18, top))
                        Color.black
                    }
                }
                // Behind the box's rounded corners too.
                .padding(.bottom, -Self.corner)
                .frame(height: top)
            // The stroke's sides and bottom are off the screen.
            let table = UnevenRoundedRectangle(topLeadingRadius: Self.corner, topTrailingRadius: Self.corner, style: .continuous)
            table
                .fill(.bar)
                .overlay { table.stroke(Color(.separator), lineWidth: 1).padding(.horizontal, -1).padding(.bottom, -2) }
                .ignoresSafeArea()
        }
    }

    static let corner: CGFloat = 18
}

/// The bears, and what each is doing: beside it in a wide box, small over
/// its head on a phone.
private struct CouncilBears: View {
    let seats: [PhoneCouncil.Seat]
    let isWide: Bool
    let box: CGFloat

    private var width: CGFloat { PhoneCouncil.pictureWidth(wide: isWide, bears: seats.count, box: box) }
    private var height: CGFloat { width * CouncilPicture.shape }

    var body: some View {
        Group {
            if isWide {
                HStack(alignment: .bottom, spacing: 0) {
                    ForEach(seats) { seat in
                        words(seat, lines: 3)
                            // Two bears on a phone: small enough that
                            // "measurement" isn't split over two lines.
                            .font(box < 560 ? .caption2 : .footnote)
                            // The pictures have a little clear space at the side.
                            .padding(.leading, width - 4)
                            // Low enough for the speech bubble to clear the name.
                            .padding(.bottom, 8)
                            .frame(maxWidth: .infinity, minHeight: height, alignment: .bottomLeading)
                    }
                }
                .padding(.top, 10)
            } else {
                HStack(alignment: .bottom, spacing: 0) {
                    ForEach(seats) { seat in
                        words(seat, lines: 2)
                            .font(.caption2)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 3)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.top, 14)
                .padding(.bottom, height + 4)
            }
        }
        // A share of a phone's width holds no larger: pressing on one shows it
        // large, as on a tab bar.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .overlay(alignment: .bottom) {
            // Its own view, so a frame of theirs redraws nothing else.
            MovingBears(seats: seats, isWide: isWide, width: width, height: height)
        }
    }

    private func words(_ seat: PhoneCouncil.Seat, lines: Int) -> some View {
        VStack(alignment: isWide ? .leading : .center, spacing: 1) {
            Text(seat.name).fontWeight(.semibold).lineLimit(1)
            Text(seat.caption).foregroundStyle(.secondary).lineLimit(lines)
        }
        .minimumScaleFactor(0.75)
        .accessibilityElement()
        .accessibilityLabel(seat.status.isEmpty ? seat.name : seat.status)
        .accessibilityAddTraits(.isStaticText)
        .accessibilityShowsLargeContentViewer { Text(seat.status.isEmpty ? seat.name : seat.status) }
    }
}

/// The bears themselves, drawn on one canvas so a paper plane can cross from
/// one to another. Still under Reduce Motion, and while the thread isn't on
/// screen.
private struct MovingBears: View {
    let seats: [PhoneCouncil.Seat]
    let isWide: Bool
    let width: CGFloat
    let height: CGFloat
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var onScreen = false
    /// When each bear took its new pose, by seat.
    @State private var changedAt: [String: Double] = [:]

    /// Room over their heads for a hop and the plane's arc.
    private static let headroom: CGFloat = 44

    private struct Posed: Equatable { var id: String; var pose: PhoneCouncil.Pose }

    var body: some View {
        let moves = !reduceMotion && onScreen && scenePhase == .active
        let poses = seats.map(\.pose)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moves)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            let motion = moves ? CouncilMotion(poses, changedAt: seats.map { changedAt[$0.id] }, at: t) : CouncilMotion(still: poses)
            let pictures = zip(seats, motion.bears).map { CouncilPicture.image($0.bear, $1.picture) }
            Canvas { canvas, size in
                draw(motion, pictures: pictures, in: &canvas, size: size)
            }
        }
        .frame(height: height + Self.headroom)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .onAppear { onScreen = true }
        .onDisappear { onScreen = false }
        .onChange(of: seats.map { Posed(id: $0.id, pose: $0.pose) }) { old, new in
            let before = Dictionary(old.map { ($0.id, $0.pose) }, uniquingKeysWith: { a, _ in a })
            for seat in new where before[seat.id].map({ $0 != seat.pose }) ?? false {
                changedAt[seat.id] = Date.now.timeIntervalSinceReferenceDate
            }
        }
    }

    private func draw(_ motion: CouncilMotion, pictures: [Image?], in canvas: inout GraphicsContext, size: CGSize) {
        guard !motion.bears.isEmpty else { return }
        let column = size.width / CGFloat(motion.bears.count)
        // More bears than fit at full size stand closer rather than overlap.
        let width = min(width, column), height = width * CouncilPicture.shape
        // A little under the edge, so nothing shows between.
        let sink: CGFloat = 1
        let frames = motion.bears.indices.map { i in
            CGRect(x: column * CGFloat(i) + (isWide ? 0 : (column - width) / 2), y: size.height - height + sink, width: width, height: height)
        }
        for (i, bear) in motion.bears.enumerated() {
            let frame = frames[i].offsetBy(dx: bear.x, dy: bear.y)
            if let picture = pictures[i] { canvas.draw(picture, in: frame) }
            for z in bear.zs {
                var drift = canvas
                drift.opacity = min(1, z * 5) * (1 - z)
                drift.draw(Text("z").font(.system(size: 9 + 5 * z, weight: .bold, design: .rounded)).foregroundStyle(.secondary),
                           at: CGPoint(x: frame.minX + frame.width * 0.9 + 6 * z, y: frame.minY + frame.height * 0.3 - 16 * z))
            }
            if bear.bubble, isWide { drawBubble(by: frame, in: canvas) }
        }
        if let plane = motion.plane {
            let from = frames[plane.from], to = frames[plane.to]
            let left = to.midX < from.midX
            // From beside the speaker's head to the near side of the other's.
            let side = left ? -1.0 : 1.0
            let (at, tilt) = plane.place(from: CGPoint(x: from.midX + side * from.width * 0.42, y: from.minY + from.height * 0.3),
                                         to: CGPoint(x: to.midX - side * to.width * 0.3, y: to.minY + to.height * 0.3))
            var sky = canvas
            sky.translateBy(x: at.x, y: at.y)
            if left { sky.scaleBy(x: -1, y: 1) }
            sky.rotate(by: .degrees(tilt))
            drawPlane(in: sky)
        }
    }

    /// Cream, with three short lines for the words, by the bear's ear.
    private func drawBubble(by frame: CGRect, in canvas: GraphicsContext) {
        let box = CGRect(x: frame.minX + frame.width * 0.82, y: frame.minY - 12, width: 30, height: 23)
        var shape = Path(roundedRect: box, cornerRadius: 7, style: .continuous)
        shape.addPath(Path { tail in
            tail.move(to: CGPoint(x: box.minX + 5, y: box.maxY - 3))
            tail.addLine(to: CGPoint(x: box.minX - 1, y: box.maxY + 5))
            tail.addLine(to: CGPoint(x: box.minX + 13, y: box.maxY - 1))
            tail.closeSubpath()
        })
        canvas.fill(shape, with: .color(Color(red: 0xF6 / 255, green: 0xEF / 255, blue: 0xDC / 255)))
        for (line, length) in [18.0, 14, 16].enumerated() {
            let y = box.minY + 6 + 5 * CGFloat(line)
            canvas.stroke(Path { $0.move(to: CGPoint(x: box.minX + 6, y: y)); $0.addLine(to: CGPoint(x: box.minX + 6 + length, y: y)) },
                          with: .color(Color(red: 0x8D / 255, green: 0x82 / 255, blue: 0x68 / 255)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
    }

    /// A folded paper plane pointing right, its middle at the origin.
    private func drawPlane(in canvas: GraphicsContext) {
        let nose = CGPoint(x: 11, y: 0), fold = CGPoint(x: -5, y: 2)
        let wing = Path { $0.addLines([nose, CGPoint(x: -10, y: -7), fold]); $0.closeSubpath() }
        let under = Path { $0.addLines([nose, fold, CGPoint(x: -6, y: 8)]); $0.closeSubpath() }
        canvas.fill(wing, with: .color(.white))
        canvas.fill(under, with: .color(Color(white: 0.82)))
        for part in [wing, under] {
            canvas.stroke(part, with: .color(Color(white: 0.2)), style: StrokeStyle(lineWidth: 1, lineJoin: .round))
        }
    }
}

/// The bears' pictures (Threadbear/Council), each read and decoded the once.
@MainActor private enum CouncilPicture {
    /// How tall one is for its width: 240 by 236.
    static let shape: CGFloat = 236.0 / 240

    private static var read: [String: Image?] = [:]

    static func image(_ bear: PhoneCouncil.Bear, _ picture: PhoneCouncil.Picture) -> Image? {
        let file = picture.file(bear)
        if let known = read[file] { return known }
        let image = Bundle.main.path(forResource: file, ofType: "webp").flatMap(UIImage.init(contentsOfFile:))
        let drawn = image.map { Image(uiImage: $0.preparingForDisplay() ?? $0) }
        read[file] = .some(drawn)
        return drawn
    }
}
