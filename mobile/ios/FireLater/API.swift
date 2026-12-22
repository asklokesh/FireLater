import Foundation
import Security
import SwiftUI

struct Session: Codable {
  let api: URL
  let tenant: String
  let name: String
  let web: URL?
  var access: String
  var refresh: String
}

struct WorkspaceError: LocalizedError {
  let message: String
  var status = 0
  var errorDescription: String? { message }
}

enum Vault {
  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.firelater.workspace.session",
    kSecAttrAccount as String: "active",
  ]

  static func read() -> Session? {
    var request = query
    request[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else { return nil }
    return try? JSONDecoder().decode(Session.self, from: data)
  }

  static func store(_ session: Session) throws {
    let data = try JSONEncoder().encode(session)
    let changes = [kSecValueData as String: data]
    var result = SecItemUpdate(query as CFDictionary, changes as CFDictionary)
    if result == errSecItemNotFound {
      var item = query
      item[kSecValueData as String] = data
      item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
      result = SecItemAdd(item as CFDictionary, nil)
    }
    guard result == errSecSuccess else {
      throw WorkspaceError(message: "Unlock your device to save this session.")
    }
  }

  static func clear() { SecItemDelete(query as CFDictionary) }
}

private final class OriginDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

@MainActor
final class Workspace: ObservableObject {
  typealias Object = [String: Any]
  @Published private(set) var session: Session? = Vault.read()
  @Published var assistantVisible = false
  @Published var thread: [ChatLine] = []
  private var rotation: Task<Session, Error>?
  private let client: URLSession
  init() {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.urlCache = nil
    configuration.timeoutIntervalForRequest = 40
    client = URLSession(
      configuration: configuration, delegate: OriginDelegate(), delegateQueue: nil)
  }

  static func origin(_ text: String) throws -> URL {
    guard let c = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
      let host = c.host, !host.isEmpty, c.user == nil, c.password == nil, c.query == nil,
      c.fragment == nil,
      c.path.isEmpty || c.path == "/",
      c.scheme == "https"
        || (c.scheme == "http" && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)),
      let url = c.url
    else {
      throw WorkspaceError(
        message: "Enter an HTTPS origin. Local simulators can also use HTTP on localhost.")
    }
    return url
  }

  private func exchange(
    _ origin: URL, _ path: String, _ method: String, _ body: Object?,
    bearer: String? = nil, cookie: String? = nil
  ) async throws -> (Object, String?) {
    guard path.hasPrefix("/v1/"), !path.contains(".."), !path.contains("\\"), !path.contains("//"),
      let url = URL(string: path, relativeTo: origin)?.absoluteURL
    else {
      throw WorkspaceError(message: "Invalid workspace operation.")
    }
    var req = URLRequest(url: url)
    req.httpMethod = method
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    if let bearer { req.setValue("Bearer " + bearer, forHTTPHeaderField: "Authorization") }
    if let cookie { req.setValue("refreshToken=" + cookie, forHTTPHeaderField: "Cookie") }
    if let body {
      req.httpBody = try JSONSerialization.data(withJSONObject: body)
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, response) = try await client.data(for: req)
    guard let http = response as? HTTPURLResponse else {
      throw WorkspaceError(message: "Could not reach the workspace.")
    }
    let json = (try? JSONSerialization.jsonObject(with: data)) as? Object ?? [:]
    guard (200..<300).contains(http.statusCode) else {
      throw WorkspaceError(
        message: json["message"] as? String ?? "The workspace returned HTTP \(http.statusCode).",
        status: http.statusCode)
    }
    let cookieHeader = http.value(forHTTPHeaderField: "Set-Cookie") ?? ""
    let refresh = HTTPCookie.cookies(
      withResponseHeaderFields: ["Set-Cookie": cookieHeader], for: url
    )
    .first(where: { $0.name == "refreshToken" })?.value
    return (json, refresh)
  }

  func login(_ endpoint: String, web: String, tenant: String, email: String, password: String)
    async throws
  {
    let origin = try Self.origin(endpoint)
    let workspaceWeb = web.isEmpty ? nil : try Self.origin(web)
    let slug = tenant.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let (json, refresh) = try await exchange(
      origin, "/v1/auth/login", "POST",
      [
        "tenant": slug, "email": email.trimmingCharacters(in: .whitespacesAndNewlines),
        "password": password,
      ])
    guard let access = json["accessToken"] as? String, let refresh else {
      throw WorkspaceError(message: "This server did not issue a complete session.")
    }
    let name = (json["user"] as? Object)?["name"] as? String ?? email
    let next = Session(
      api: origin, tenant: slug, name: name, web: workspaceWeb, access: access, refresh: refresh)
    try Vault.store(next)
    thread = []
    session = next
  }

  private func rotate(_ active: Session) async throws -> Session {
    if let rotation { return try await rotation.value }
    let task = Task { () throws -> Session in
      let (response, refresh) = try await exchange(
        active.api, "/v1/auth/refresh", "POST",
        ["tenant": active.tenant], cookie: active.refresh)
      guard let access = response["accessToken"] as? String, let refresh,
        self.session?.refresh == active.refresh
      else { throw WorkspaceError(message: "Please sign in again.") }
      var next = active
      next.access = access
      next.refresh = refresh
      try Vault.store(next)
      session = next
      return next
    }
    rotation = task
    defer { rotation = nil }
    do { return try await task.value } catch let e as WorkspaceError
      where [400, 401, 403].contains(e.status)
    {
      if session?.refresh == active.refresh { clear() }
      throw e
    }
  }

  func call(_ path: String, _ method: String = "GET", _ body: Object? = nil) async throws -> Object
  {
    guard let current = session else { throw WorkspaceError(message: "Sign in to your workspace.") }
    let revoke = path == "/v1/auth/logout"
    do {
      return try await exchange(
        current.api, path, method, body, bearer: current.access,
        cookie: revoke ? current.refresh : nil
      ).0
    } catch let e as WorkspaceError where e.status == 401 {
      guard let active = session, active.tenant == current.tenant, active.api == current.api else {
        throw e
      }
      let next = active.access == current.access ? try await rotate(current) : active
      return try await exchange(
        next.api, path, method, body, bearer: next.access, cookie: revoke ? next.refresh : nil
      ).0
    }
  }

  private func clear() {
    rotation?.cancel()
    rotation = nil
    session = nil
    assistantVisible = false
    thread = []
    Vault.clear()
  }

  func logout() async {
    _ = try? await call("/v1/auth/logout", "POST")
    clear()
  }
}

struct ChatLine: Identifiable {
  let id = UUID()
  let role: String
  let content: String
  var proposal: Workspace.Object?
  var links: [Workspace.Object] = []
}

extension Dictionary where Key == String, Value == Any {
  func text(_ key: String, _ fallback: String = "") -> String { self[key] as? String ?? fallback }
}
