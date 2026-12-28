import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers
@testable import ThreadbearKit

@Suite struct ProfileTests {
    @Test func aLetterStandsInForThePicture() throws {
        #expect(PhoneProfile(name: "sam lee").letter == "S")
        #expect(PhoneProfile(name: " (Élodie)").letter == "É")
        #expect(PhoneProfile(name: "🐻").letter == nil)
        #expect(PhoneProfile().letter == nil)
        let heard = try JSONDecoder().decode(PhoneProfile.self, from: Data(#"{"name":"Sam","picture":"https://x.convex.cloud/api/storage/1","later":true}"#.utf8))
        #expect(heard == PhoneProfile(name: "Sam", picture: URL(string: "https://x.convex.cloud/api/storage/1")))
    }

    /// A wide photo with its place on it: the middle square, small, place gone.
    @Test func aPortraitIsASmallSquareWithNoPlaceOnIt() throws {
        let context = try #require(CGContext(data: nil, width: 1600, height: 800, bitsPerComponent: 8, bytesPerRow: 0,
                                             space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        context.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 1600, height: 800))
        let out = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil))
        let place: [CFString: Any] = [kCGImagePropertyGPSDictionary: [kCGImagePropertyGPSLatitude: 33.6, kCGImagePropertyGPSLatitudeRef: "S"]]
        CGImageDestinationAddImage(destination, try #require(context.makeImage()), place as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))
        func properties(_ data: Data) throws -> [CFString: Any] {
            let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
            return try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        }
        #expect(try properties(out as Data)[kCGImagePropertyGPSDictionary] != nil)

        let portrait = try #require(PhotoPrep.portrait(from: out as Data))
        let made = try properties(portrait.jpeg)
        #expect(made[kCGImagePropertyPixelWidth] as? Int == PhotoPrep.portraitPixels)
        #expect(made[kCGImagePropertyPixelHeight] as? Int == PhotoPrep.portraitPixels)
        #expect(made[kCGImagePropertyGPSDictionary] == nil)
        #expect(PhotoPrep.portrait(from: Data("nope".utf8)) == nil)
    }
}
