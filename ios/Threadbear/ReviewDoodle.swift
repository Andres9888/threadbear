import CoreGraphics
import Foundation
import ThreadbearKit

// The agent's marks on a review's picture, drawn by hand as the Mac draws
// them: a port of the strokes in desktop/core/src/review_canvas.rs, which is
// the source of truth.

nonisolated extension CGRect {
    /// A point given as fractions of this rect.
    func at(_ fx: Double, _ fy: Double) -> CGPoint { CGPoint(x: minX + CGFloat(fx) * width, y: minY + CGFloat(fy) * height) }

    /// A mark's box on this rect, unnormalised as the Mac's is (an arrow's
    /// box runs tail to head).
    func part(_ box: [Double]) -> CGRect {
        guard box.count == 4 else { return .zero }
        let a = at(box[0], box[1]), b = at(box[2], box[3])
        return CGRect(x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y)
    }
}

/// A pen stroke: a start and cubic segments (control 1, control 2, end).
nonisolated struct ReviewStroke {
    var start: CGPoint
    var curves: [[CGPoint]]

    /// A smooth stroke through points (Catmull-Rom).
    static func through(_ points: [CGPoint]) -> ReviewStroke {
        guard let start = points.first else { return ReviewStroke(start: .zero, curves: []) }
        var curves: [[CGPoint]] = []
        if points.count > 1 {
            for i in 0..<(points.count - 1) {
                let p0 = points[max(0, i - 1)], p1 = points[i], p2 = points[i + 1]
                let p3 = i + 2 < points.count ? points[i + 2] : p2
                curves.append([
                    CGPoint(x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6),
                    CGPoint(x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6),
                    p2,
                ])
            }
        }
        return ReviewStroke(start: start, curves: curves)
    }

    func add(to path: CGMutablePath) {
        path.move(to: start)
        for c in curves { path.addCurve(to: c[2], control1: c[0], control2: c[1]) }
    }
}

/// The Mac's seeded wobble (mulberry32), so a mark draws the same every time
/// and the same as on the Mac.
nonisolated struct ReviewWobble {
    var state: UInt32
    mutating func next() -> CGFloat {
        state = state &+ 0x6D2B_79F5
        var t = state
        t = (t ^ (t >> 15)) &* (t | 1)
        t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
        return CGFloat(Float(t ^ (t >> 14)) / Float(UInt32.max))
    }
}

nonisolated enum ReviewDoodle {
    /// The Mac's seed for a mark's wobble: option × 97 + shot × 13 + mark + 7.
    /// Its own function, typed step by step: inline in the view builder it
    /// took Xcode 26's type checker past its time limit.
    static func seed(option: Int, shot: Int, mark: Int) -> UInt32 {
        let base: Int = option * 97
        let withShot: Int = base + shot * 13
        let total: Int = withShot + mark + 7
        return UInt32(truncatingIfNeeded: total)
    }

    /// A loop round a box, a little more than once round, the ends crossing.
    static func circle(_ part: CGRect, seed: UInt32) -> ReviewStroke {
        var w = ReviewWobble(state: seed)
        let c = CGPoint(x: part.origin.x + part.width / 2, y: part.origin.y + part.height / 2)
        let rx = part.width / 2 * 1.42 + 8, ry = part.height / 2 * 1.42 + 8
        let start = -2.2 + w.next() * 0.6
        let turn = 2 * CGFloat.pi * 1.12
        let n = 22
        let points = (0...n).map { i -> CGPoint in
            let t = start + turn * CGFloat(i) / CGFloat(n)
            let k = 1 + (w.next() - 0.5) * 0.06 + (CGFloat(i) / CGFloat(n)) * 0.05
            return CGPoint(x: c.x + cos(t) * rx * k, y: c.y + sin(t) * ry * k)
        }
        return .through(points)
    }

    /// Two passes under a box's bottom edge, the second a touch lower.
    static func underline(_ part: CGRect, seed: UInt32) -> [ReviewStroke] {
        var w = ReviewWobble(state: seed)
        let bottom = part.origin.y + part.height
        return (0..<2).map { pass in
            let points = (0...6).map { i -> CGPoint in
                let f = CGFloat(i) / 6
                return CGPoint(x: part.origin.x - 6 + (part.width + 18) * f,
                               y: bottom + 4 + CGFloat(pass) * 5 + (w.next() - 0.5) * 3 + sin(f * .pi) * 2)
            }
            return .through(points)
        }
    }

    /// A marker swipe's middle line, a little uphill; drawn as thick as the box.
    static func swipe(_ part: CGRect) -> ReviewStroke {
        let h = part.height, x = part.origin.x, y = part.origin.y
        return .through([CGPoint(x: x - 6, y: y + h * 0.55 + 2), CGPoint(x: x + part.width / 2, y: y + h * 0.5),
                         CGPoint(x: x + part.width + 6, y: y + h * 0.45 - 2)])
    }

    /// An open arrowhead at a stroke's end.
    static func arrowhead(_ stroke: ReviewStroke, size: CGFloat) -> ReviewStroke {
        guard let last = stroke.curves.last else { return ReviewStroke(start: .zero, curves: []) }
        let end = last[2]
        let from = last[1] != end ? last[1] : last[0]
        let len = max(0.001, hypot(end.x - from.x, end.y - from.y))
        let dx = (end.x - from.x) / len, dy = (end.y - from.y) / len
        let b = CGPoint(x: end.x - dx * size, y: end.y - dy * size)
        let wing = size * 0.56
        let one = CGPoint(x: b.x - dy * wing, y: b.y + dx * wing), two = CGPoint(x: b.x + dy * wing, y: b.y - dx * wing)
        return ReviewStroke(start: one, curves: [[one, end, end], [end, two, two]])
    }

    /// A short bowed arrow landing on `to`, from the side with more room
    /// (`arrowStrokes` in web/src/review-model.ts).
    static func arrow(_ picture: CGRect, to: CGPoint) -> [ReviewStroke] {
        let dx: CGFloat = to.x > picture.midX ? -1 : 1
        let dy: CGFloat = to.y > picture.midY ? -1 : 1
        let from = CGPoint(x: to.x + dx * min(54, picture.width * 0.2), y: to.y + dy * min(40, picture.height * 0.2))
        let shaft = ReviewStroke(start: from, curves: [[CGPoint(x: from.x, y: from.y + (to.y - from.y) * 0.55),
                                                        CGPoint(x: to.x + (from.x - to.x) * 0.45, y: to.y), to]])
        return [shaft, arrowhead(shaft, size: 12)]
    }

    /// One of the agent's marks. An arrow points at its box's centre.
    static func strokes(_ picture: CGRect, _ mark: PhoneDesignReview.AgentMark, seed: UInt32) -> [ReviewStroke] {
        let part = picture.part(mark.box)
        switch mark.kind {
        case "circle": return [circle(part, seed: seed)]
        case "underline": return underline(part, seed: seed)
        case "highlight": return [swipe(part)]
        case "arrow": return arrow(picture, to: CGPoint(x: part.midX, y: part.midY))
        default: return []
        }
    }
}
