import XCTest

final class MobileJourney: XCTestCase {
  typealias Object = [String: Any]
  private var base: String {
    ProcessInfo.processInfo.environment["FIRELATER_TEST_API"] ?? "http://127.0.0.1:3001"
  }

  private func call(_ path: String, _ method: String, _ body: Object? = nil, _ token: String? = nil)
    async throws -> Object
  {
    guard let origin = URL(string: base), ["127.0.0.1", "localhost"].contains(origin.host ?? "")
    else {
      throw NSError(
        domain: "LocalFixture", code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Use a local acceptance workspace."])
    }
    var request = URLRequest(url: URL(string: path, relativeTo: origin)!)
    request.httpMethod = method
    if let token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
    if let body {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let (data, http) = try await URLSession.shared.data(for: request)
    let status = (http as? HTTPURLResponse)?.statusCode ?? 0
    guard (200..<300).contains(status) else {
      throw NSError(domain: "WorkspaceFixture", code: status)
    }
    return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? Object)
  }

  @MainActor
  func testSignInCommentAssistantAndRestore() async throws {
    continueAfterFailure = false
    let slug = "ios-" + UUID().uuidString.lowercased().prefix(8)
    let email = "mobile@example.test"
    let password = "Aa1!" + UUID().uuidString
    let account = try await call(
      "/v1/auth/register", "POST",
      [
        "tenantSlug": slug, "tenantName": "Native mobile acceptance",
        "adminName": "Mobile operator", "adminEmail": email, "adminPassword": password,
      ])
    let token = try XCTUnwrap(account["accessToken"] as? String)
    let user = try XCTUnwrap((account["user"] as? Object)?["id"] as? String)
    let issue = try await call(
      "/v1/issues", "POST",
      ["title": "Review mobile deployment", "assignedTo": user, "priority": "high",
       "description": "<p>Deploy <strong>safely</strong> at 2 &lt; 3</p>"], token)
    let id = try XCTUnwrap(issue["id"] as? String)
    let reference = try XCTUnwrap(issue["issue_number"] as? String)
    let app = XCUIApplication()
    app.launchArguments = ["-apiOrigin", base, "-workspace", ""]
    app.launch()
    if !app.textFields["tenant"].exists {
      app.buttons["Account"].tap()
      app.buttons["Sign out"].tap()
      app.buttons["Sign out"].tap()
    }
    app.textFields["tenant"].tap()
    app.textFields["tenant"].typeText(String(slug))
    app.textFields["email"].tap()
    app.textFields["email"].typeText(email)
    app.secureTextFields["password"].tap()
    app.secureTextFields["password"].typeText(password)
    app.buttons["signIn"].tap()
    let record = app.buttons["work-" + reference]
    XCTAssertTrue(record.waitForExistence(timeout: 15))
    record.tap()
    XCTAssertTrue(app.staticTexts["Deploy safely at 2 < 3"].waitForExistence(timeout: 10))
    let comment = app.textFields["comment"]
    XCTAssertTrue(comment.waitForExistence(timeout: 10))
    comment.tap()
    comment.typeText("Verified on native iOS")
    app.buttons["Post comment"].tap()
    XCTAssertTrue(app.staticTexts["Verified on native iOS"].waitForExistence(timeout: 10))
    let saved = try await call("/v1/issues/" + id + "/comments", "GET", nil, token)
    XCTAssertTrue(
      (saved["data"] as? [Object] ?? []).contains {
        ($0["content"] as? String)?.contains("Verified on native iOS") == true
      })
    app.buttons["assistant"].tap()
    app.buttons["Summarize my work"].tap()
    XCTAssertTrue(
      app.staticTexts.containing(
        NSPredicate(format: "label CONTAINS %@", "You have 1 assigned work")
      ).firstMatch.waitForExistence(timeout: 10))
    app.buttons["Provider settings"].tap()
    XCTAssertTrue(app.navigationBars["Provider settings"].waitForExistence(timeout: 5))
    app.terminate()
    app.launch()
    XCTAssertTrue(record.waitForExistence(timeout: 10))
  }
}
