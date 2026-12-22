import SwiftUI
import SwiftSoup

struct WorkItem: Identifiable {
  let id: UUID
  let kind: String
  let title: String
  let reference: String
  let priority: String
  let status: String
  init?(_ json: Workspace.Object) {
    guard let id = UUID(uuidString: json.text("id")),
      ["issue", "request", "change"].contains(json.text("kind"))
    else { return nil }
    self.id = id
    kind = json.text("kind")
    title = json.text("title")
    reference = json.text("reference")
    priority = json.text("priority")
    status = json.text("status")
  }
  var path: String { "/v1/" + kind + "s/" + id.uuidString.lowercased() }
}

struct WorkQueue: View {
  @EnvironmentObject var workspace: Workspace
  @State private var items: [WorkItem] = []
  @State private var filter = "all"
  @State private var page = 1
  @State private var total = 0
  @State private var busy = true
  @State private var error = ""
  @State private var signingOut = false
  private let filters = ["all", "issue", "request", "change"]
  var body: some View {
    NavigationStack {
      List {
        Section {
          VStack(alignment: .leading, spacing: 7) {
            Label(workspace.session?.tenant ?? "", systemImage: "building.2").font(
              .subheadline.weight(.medium)
            ).foregroundStyle(.mint)
            Text("My work").font(.largeTitle.bold()).foregroundStyle(.white)
            Text("Assigned issues, service requests and changes.").foregroundStyle(
              .white.opacity(0.84))
          }.padding(.vertical, 10)
        }.listRowBackground(deep)
        Picker("Work type", selection: $filter) {
          ForEach(filters, id: \.self) { Text($0 == "all" ? "All" : readable($0) + "s").tag($0) }
        }.pickerStyle(.segmented)
        Section("Assigned work") {
          if busy {
            ProgressView("Loading work")
          } else if !error.isEmpty {
            Text(error).foregroundStyle(.red)
            Button("Try again") { Task { await load(1) } }
          } else if items.isEmpty {
            ContentUnavailableView(
              "No assigned work", systemImage: "tray",
              description: Text("Work assigned to you will appear here."))
          } else {
            ForEach(items) { item in
              NavigationLink {
                RecordView(item: item)
              } label: {
                VStack(alignment: .leading, spacing: 5) {
                  Text(item.reference).font(.caption.monospaced().weight(.semibold))
                    .foregroundStyle(tide)
                  Text(item.title).font(.headline)
                  Text(readable(item.priority) + " · " + readable(item.status)).font(.subheadline)
                    .foregroundStyle(.secondary)
                }.padding(.vertical, 3)
              }.accessibilityIdentifier("work-" + item.reference)
            }
            if items.count < total { Button("Load more") { Task { await load(page + 1) } } }
          }
        }
      }.navigationTitle("FireLater").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) {
            Menu {
              Button("Sign out", role: .destructive) { signingOut = true }
            } label: {
              Label("Account", systemImage: "person.crop.circle")
            }
          }
          ToolbarItem(placement: .topBarTrailing) { AssistantButton() }
        }
        .confirmationDialog("Sign out of this workspace?", isPresented: $signingOut) {
          Button("Sign out", role: .destructive) { Task { await workspace.logout() } }
        }
        .task(id: filter) { await load(1) }
        .refreshable { await load(1) }
    }
  }
  private func load(_ target: Int) async {
    let current = filter
    if target == 1 { busy = true }
    do {
      let json = try await workspace.call("/v1/my-work?type=" + current + "&page=" + String(target))
      guard filter == current, !Task.isCancelled else { return }
      let next = (json["items"] as? [Workspace.Object] ?? []).compactMap(WorkItem.init)
      items =
        target == 1
        ? next : items + next.filter { candidate in !items.contains { $0.id == candidate.id } }
      total = json["total"] as? Int ?? items.count
      page = target
      error = ""
    } catch {
      guard filter == current, !Task.isCancelled else { return }
      self.error = error.localizedDescription
    }
    busy = false
  }
}

struct RecordView: View {
  @EnvironmentObject var workspace: Workspace
  let item: WorkItem
  @State private var detail: Workspace.Object = [:]
  @State private var comments: [Workspace.Object] = []
  @State private var canComment = false
  @State private var canWriteInternal = false
  @State private var internalNote = false
  @State private var draft = ""
  @State private var busy = false
  @State private var error = ""
  var body: some View {
    List {
      Section {
        Text(item.title).font(.title2.bold())
        LabeledContent("Status", value: readable(detail.text("status", item.status)))
        LabeledContent("Priority", value: readable(detail.text("priority", item.priority)))
        if !detail.text("description").isEmpty { Text(recordText(detail.text("description"))) }
      }
      Section("Activity") {
        if comments.isEmpty { Text("No comments yet").foregroundStyle(.secondary) }
        ForEach(Array(comments.enumerated()), id: \.offset) { _, c in
          VStack(alignment: .leading, spacing: 5) {
            Text(c.text("user_name", c.text("author_name", "Workspace member"))).font(
              .caption.bold()
            ).foregroundStyle(tide)
            if c["is_internal"] as? Bool == true { Text("Internal note").font(.caption).foregroundStyle(.secondary) }
            Text(recordText(c.text("content")))
          }
        }
      }
      if canComment {
        Section("Comment") {
          TextField("Add a comment", text: $draft, axis: .vertical).lineLimit(1...6)
            .accessibilityIdentifier("comment")
          if canWriteInternal { Toggle("Internal note", isOn: $internalNote).accessibilityIdentifier("internal-note") }
          Button(busy ? "Posting…" : "Post comment") {
            busy = true
            Task {
              do {
                _ = try await workspace.call(
                  item.path + "/comments", "POST", ["content": draft, "isInternal": canWriteInternal && internalNote])
                draft = ""
                internalNote = false
                await reload()
              } catch { self.error = error.localizedDescription }
              busy = false
            }
          }.disabled(
            busy || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || draft.count > 5000)
        }
      }
      if !error.isEmpty { Text(error).foregroundStyle(.red) }
    }.navigationTitle(item.reference).navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .topBarTrailing) { AssistantButton() } }
      .task { await reload() }.refreshable { await reload() }
  }
  func reload() async {
    do {
      detail = try await workspace.call(item.path)
      comments =
        try await workspace.call(item.path + "/comments")["data"] as? [Workspace.Object] ?? []
      let me = try await workspace.call("/v1/auth/me")
      let admin = (me["roles"] as? [String] ?? []).contains("admin")
      let permissions = me["permissions"] as? [String] ?? []
      canWriteInternal = admin || permissions.contains(item.kind + "s:update")
      canComment = canWriteInternal || (item.kind == "change" && permissions.contains("changes:read"))
      error = ""
    } catch { self.error = error.localizedDescription }
  }
}

// The HTML parser only produces native Text runs. Embedded media never opens a network connection.
private let recordHTMLPattern = #"</?(?:p|div|span|br|strong|em|b|i|u|s|del|ins|mark|sup|sub|h[1-6]|ol|ul|li|dl|dt|dd|a|pre|code|blockquote|table|thead|tbody|tr|td|th|img|script|style|iframe|svg|form)(?=[\s/>])"#

private func safeRecordLink(_ url: URL?) -> URL? {
  guard let url, let scheme = url.scheme?.lowercased(),
        ["http", "https", "tel", "mailto"].contains(scheme), url.user == nil,
        url.password == nil else { return nil }
  return url
}

func recordText(_ source: String) -> AttributedString {
  guard source.range(of: recordHTMLPattern, options: [.regularExpression, .caseInsensitive]) != nil,
        let body = try? SwiftSoup.parseBodyFragment(source).body() else {
    var result = (try? AttributedString(markdown: source, options: .init(
      interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(source)
    for run in Array(result.runs) where run.link != nil && safeRecordLink(run.link) == nil {
      result[run.range].link = nil
    }
    return result
  }

  var result = AttributedString()
  var pendingBreak = false
  func append(_ value: String, _ intent: InlinePresentationIntent, _ link: URL?) {
    guard !value.isEmpty else { return }
    if pendingBreak && !result.characters.isEmpty { result += AttributedString("\n") }
    pendingBreak = false
    var part = AttributedString(value)
    part.inlinePresentationIntent = intent
    part.link = link
    result += part
  }
  func render(_ node: Node, _ intent: InlinePresentationIntent = [], _ link: URL? = nil,
              preformatted: Bool = false) {
    if let text = node as? TextNode {
      let value = text.getWholeText()
      if !preformatted && pendingBreak &&
          value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return }
      append(preformatted ? value : value.replacingOccurrences(
        of: #"[ \n\r\t]+"#, with: " ", options: .regularExpression), intent, link)
      return
    }
    guard let element = node as? Element else { return }
    let tag = element.tagName().lowercased()
    if ["script", "style", "iframe", "svg", "math", "object", "template", "form", "head"].contains(tag) { return }
    var nextIntent = intent
    var nextLink = link
    let block = ["p","div","h1","h2","h3","h4","h5","h6","li","dt","dd","blockquote","pre","tr"].contains(tag)
    if block { pendingBreak = true }
    switch tag {
    case "br": append("\n", intent, link); return
    case "b", "strong", "th", "h1", "h2", "h3", "h4", "h5", "h6": nextIntent.insert(.stronglyEmphasized)
    case "i", "em", "cite": nextIntent.insert(.emphasized)
    case "code", "kbd", "pre", "samp": nextIntent.insert(.code)
    case "s", "del": nextIntent.insert(.strikethrough)
    case "a": nextLink = safeRecordLink(URL(string: (try? element.attr("href")) ?? ""))
    case "img": append((try? element.attr("alt")) ?? "", intent, link); return
    case "li":
      if let list = element.parent(), list.tagName() == "ol" {
        let start = Int((try? list.attr("start")) ?? "") ?? 1
        let index = (try? element.elementSiblingIndex()) ?? 0
        append("\(start + index). ", intent, link)
      } else { append("• ", intent, link) }
    default: break
    }
    for child in element.getChildNodes() {
      render(child, nextIntent, nextLink, preformatted: preformatted || tag == "pre")
    }
    if block { pendingBreak = true }
    if ["td","th"].contains(tag) { append("  ", intent, link) }
  }
  render(body)
  return result
}
