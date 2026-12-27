import Foundation
import Testing
@testable import ThreadbearKit

@Suite struct LivePagesTests {
    private final class Answer: ConvexTransport {
        let text: String
        init(_ text: String) { self.text = text }
        func mutation(_ name: String, _ args: [String: JSONValue]) async throws -> Data { Data() }
        func query(_ name: String, _ args: [String: JSONValue]) async throws -> Data { Data(text.utf8) }
        func subscribe(_ name: String, _ args: [String: JSONValue]) -> AsyncThrowingStream<Data, Error> { AsyncThrowingStream { $0.finish() } }
        func connectionStates() -> AsyncStream<Bool> { AsyncStream { $0.yield(true) } }
    }

    @Test func aRowSaysWhoCanOpenItAndWhereItIs() async throws {
        let answer = Answer(#"[{"url":"https://x.convex.site/a/abc123","title":"RSVP","visibility":"public","hasTables":true,"updatedAt":1000,"project":"Dog walks"},{"url":"javascript:alert(1)","title":"","visibility":"later","hasTables":false,"updatedAt":0}]"#)
        let pages = try await ConvexBackend(transport: answer, token: "tb_x").livePages()
        #expect(pages[0].slug == "abc123" && pages[0].detail == "Shared · Saves data" && pages[0].link != nil && pages[0].project == "Dog walks")
        #expect(pages[1].name == "Live page" && pages[1].detail == "Private" && pages[1].link == nil && pages[1].project == nil)
    }

    @Test func aPageThatHasGoneIsNil() async throws {
        #expect(try await ConvexBackend(transport: Answer("null"), token: "tb_x").livePage(slug: "a") == nil)
        #expect(try await ConvexBackend(transport: Answer(#"{"html":"<p>","guard":"g"}"#), token: "tb_x").livePage(slug: "a")?.html == "<p>")
    }

    @Test func searchTakesEveryWordInAnyOrder() async throws {
        let pages = try await FakeBackend(turnDelay: .zero).livePages()
        #expect(PhoneLivePage.matching("rsvp walk", in: pages).map(\.title) == ["Walk sharing RSVP"])
        #expect(PhoneLivePage.matching(" ", in: pages) == pages)
        #expect(PhoneLivePage.matching("nope", in: pages).isEmpty)
    }
}
