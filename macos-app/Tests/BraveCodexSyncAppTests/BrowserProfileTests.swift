import Foundation
import XCTest
@testable import BraveCodexSyncApp

final class BrowserProfileTests: XCTestCase {
  private func withHome(_ operation: (URL) throws -> Void) throws {
    let home = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: home, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: home) }
    try operation(home)
  }

  private func createProfile(_ channel: String, _ profile: String = "Default", home: URL) throws -> URL {
    let url = home.appending(path: "Library/Application Support/BraveSoftware/\(channel)/\(profile)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  func testStableAndBetaResolveSeparateDirectories() throws {
    try withHome { home in
      let stable = try createProfile("Brave-Browser", home: home)
      let beta = try createProfile("Brave-Browser-Beta", home: home)
      XCTAssertEqual(FullDiskAccess.profileDirectory(browserID: "brave", home: home), stable)
      XCTAssertEqual(FullDiskAccess.profileDirectory(browserID: "brave-beta", home: home), beta)
    }
  }

  func testMissingBetaDoesNotUseStableProfile() throws {
    try withHome { home in
      _ = try createProfile("Brave-Browser", home: home)
      XCTAssertFalse(FullDiskAccess.profileExists(browserID: "brave-beta", home: home))
      XCTAssertTrue(FullDiskAccess.profileExists(browserID: "brave", home: home))
    }
  }

  func testBetaUsesLastUsedProfileMetadata() throws {
    try withHome { home in
      _ = try createProfile("Brave-Browser-Beta", home: home)
      let selected = try createProfile("Brave-Browser-Beta", "Profile 3", home: home)
      let localState = selected.deletingLastPathComponent().appending(path: "Local State")
      try Data(#"{"profile":{"last_used":"Profile 3"}}"#.utf8).write(to: localState)
      XCTAssertEqual(FullDiskAccess.profileDirectory(browserID: "brave-beta", home: home), selected)
    }
  }

  func testARegularFileIsNotAProfileDirectory() throws {
    try withHome { home in
      let root = home.appending(path: "Library/Application Support/BraveSoftware/Brave-Browser-Beta")
      try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
      try Data().write(to: root.appending(path: "Default"))
      XCTAssertFalse(FullDiskAccess.profileExists(browserID: "brave-beta", home: home))
    }
  }

  func testUnknownBrowserHasNoProfile() throws {
    try withHome { home in
      XCTAssertNil(FullDiskAccess.profileDirectory(browserID: "unknown", home: home))
      XCTAssertFalse(FullDiskAccess.profileExists(browserID: "unknown", home: home))
    }
  }
}
