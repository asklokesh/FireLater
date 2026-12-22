import SwiftUI

struct AssistantView: View {
  @EnvironmentObject var workspace: Workspace
  @Environment(\.dismiss) var dismiss
  @State private var input = ""
  @State private var working = false
  @State private var message = ""
  @State private var settings = false
  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        ScrollViewReader { reader in
          ScrollView {
            LazyVStack(alignment: .leading, spacing: 14) {
              if workspace.thread.isEmpty {
                Image(systemName: "sparkles").font(.largeTitle).foregroundStyle(tide)
                Text("How can I help?").font(.title.bold())
                Text("Ask about your workspace or check your assigned work.").foregroundStyle(
                  .secondary)
                Button("Summarize my work") { Task { await send("Summarize my work") } }
                  .buttonStyle(.bordered)
              }
              ForEach(workspace.thread) { line in
                VStack(alignment: .leading, spacing: 7) {
                  Text(line.role == "user" ? "You" : "FireLater").font(.caption.bold())
                    .foregroundStyle(tide)
                  Text(line.content).textSelection(.enabled)
                  ForEach(Array(line.links.enumerated()), id: \.offset) { _, link in
                    if let base = workspace.session?.web,
                      let url = localLink(link.text("href"), base: base)
                    {
                      Link(link.text("label", "Open workspace"), destination: url)
                    }
                  }
                  if let p = line.proposal, let id = UUID(uuidString: p.text("id")) {
                    Text("Review workspace change").font(.headline)
                    Text(p.text("method") + " " + p.text("path")).font(.caption.monospaced())
                    if let body = p["body"], JSONSerialization.isValidJSONObject(body),
                      let data = try? JSONSerialization.data(
                        withJSONObject: body, options: [.prettyPrinted, .sortedKeys])
                    {
                      Text(String(decoding: data, as: UTF8.self)).font(.caption.monospaced())
                        .textSelection(.enabled)
                    }
                    HStack {
                      Button("Confirm change") { Task { await decide(line.id, id, "confirm") } }
                        .buttonStyle(.borderedProminent)
                      Button("Cancel") { Task { await decide(line.id, id, "cancel") } }
                    }.disabled(working)
                  }
                }.padding(13).background(
                  Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 13)
                ).id(line.id)
              }
            }.frame(maxWidth: .infinity, alignment: .leading).padding()
          }.background(Color(.systemGroupedBackground))
            .onChange(of: workspace.thread.last?.id) { _, id in
              if let id { withAnimation { reader.scrollTo(id, anchor: .bottom) } }
            }
        }
        if !message.isEmpty {
          Text(message).font(.footnote).foregroundStyle(.red).padding(.horizontal)
        }
        HStack(alignment: .bottom) {
          TextField("Message the assistant", text: $input, axis: .vertical).lineLimit(1...5)
            .textFieldStyle(.roundedBorder)
          Button {
            let text = input
            input = ""
            Task { await send(text) }
          } label: {
            Label(working ? "Sending" : "Send", systemImage: "arrow.up.circle.fill").labelStyle(
              .iconOnly
            ).font(.title)
          }.disabled(
            working || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
              || input.count > 4000)
        }.padding()
      }.navigationTitle("Ask FireLater").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .topBarLeading) { Button("Done") { dismiss() } }
          ToolbarItem(placement: .topBarTrailing) {
            Button {
              settings = true
            } label: {
              Label("Provider settings", systemImage: "slider.horizontal.3")
            }
          }
        }
        .sheet(isPresented: $settings) { ProviderSettings() }
    }
  }

  private func localLink(_ path: String, base: URL) -> URL? {
    guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.contains("\\"), !path.contains("%"),
      !path.contains(".."),
      let url = URL(string: path, relativeTo: base)?.absoluteURL,
      url.host == base.host, url.port == base.port, url.scheme == base.scheme
    else { return nil }
    return url
  }

  private func append(_ result: Workspace.Object) {
    let notice =
      result["privateAction"] != nil && workspace.session?.web == nil
      ? "\nOpen the web workspace to complete the private form." : ""
    workspace.thread.append(
      ChatLine(
        role: "assistant", content: result.text("message") + notice,
        proposal: result["proposal"] as? Workspace.Object,
        links: result["links"] as? [Workspace.Object] ?? []))
  }

  private func send(_ value: String) async {
    guard !working else { return }
    working = true
    message = ""
    let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
    defer { working = false }
    workspace.thread.append(.init(role: "user", content: text))
    do {
      if ["summarize my work", "show my work", "my work"].contains(text.lowercased()) {
        let work = try await workspace.call("/v1/my-work")
        let counts = work["counts"] as? [String: Int] ?? [:]
        let total = work["total"] as? Int ?? 0
        append([
          "message":
            "You have \(total) assigned work items. Issues: \(counts["issue"] ?? 0), requests: \(counts["request"] ?? 0), changes: \(counts["change"] ?? 0)."
        ])
      } else {
        var budget = 24000
        var history: [[String: String]] = []
        for line in workspace.thread.suffix(16).reversed() {
          let content = String(line.content.prefix(4000))
          if budget < content.utf16.count { break }
          budget -= content.utf16.count
          history.insert(["role": line.role, "content": content], at: 0)
        }
        append(
          try await workspace.call(
            "/v1/assistant/chat", "POST", ["messages": history, "pathname": "/my-work"]))
      }
    } catch { message = error.localizedDescription }
  }

  private func decide(_ line: UUID, _ proposal: UUID, _ decision: String) async {
    guard !working else { return }
    working = true
    message = ""
    defer { working = false }
    do {
      let reply = try await workspace.call(
        "/v1/assistant/proposals/" + proposal.uuidString.lowercased() + "/" + decision, "POST")
      if let index = workspace.thread.firstIndex(where: { $0.id == line }) {
        workspace.thread[index].proposal = nil
      }
      append(reply)
    } catch { message = error.localizedDescription }
  }
}

struct ProviderSettings: View {
  @EnvironmentObject var workspace: Workspace
  @Environment(\.dismiss) var dismiss
  @State private var provider = "openai"
  @State private var model = ""
  @State private var key = ""
  @State private var providers: [Workspace.Object] = []
  @State private var active = ""
  @State private var status = ""
  @State private var busy = true
  @State private var disconnect = false
  private var configured: Bool {
    providers.first(where: { $0.text("provider") == provider })?["configured"] as? Bool == true
  }
  var body: some View {
    NavigationStack {
      Form {
        Section("Model connection") {
          Picker("Provider", selection: $provider) {
            Text("OpenAI").tag("openai")
            Text("Claude").tag("anthropic")
            Text("OpenRouter").tag("openrouter")
          }
          TextField("Model ID", text: $model)
          SecureField(configured ? "Replacement API key (optional)" : "API key", text: $key)
          LabeledContent("Current provider", value: active.isEmpty ? "None" : active)
        }
        Section {
          Button("Save connection") { Task { await save() } }.disabled(
            busy || model.isEmpty || (!configured && key.isEmpty))
          if configured { Button("Disconnect", role: .destructive) { disconnect = true } }
        } footer: {
          Text("Your key is sent directly to your workspace’s provider settings.")
        }
        if !status.isEmpty { Text(status) }
      }.textInputAutocapitalization(.never).autocorrectionDisabled()
        .navigationTitle("Provider settings").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          Button("Done") {
            key = ""
            dismiss()
          }
        }
        .onChange(of: provider) { _, _ in updateModel() }
        .task {
          do {
            apply(try await workspace.call("/v1/assistant/settings"))
            if !active.isEmpty { provider = active }
          } catch { status = error.localizedDescription }
          busy = false
        }
        .confirmationDialog("Disconnect this provider?", isPresented: $disconnect) {
          Button("Disconnect", role: .destructive) {
            Task {
              busy = true
              do {
                apply(try await workspace.call("/v1/assistant/settings/" + provider, "DELETE"))
                status = "Provider disconnected."
              } catch { status = error.localizedDescription }
              busy = false
            }
          }
        }
    }
  }
  private func apply(_ result: Workspace.Object) {
    providers = result["providers"] as? [Workspace.Object] ?? []
    active = result.text("activeProvider")
    updateModel()
  }
  private func updateModel() {
    key = ""
    model = providers.first(where: { $0.text("provider") == provider })?.text("model") ?? ""
  }
  private func save() async {
    busy = true
    var body = ["provider": provider, "model": model]
    if !key.isEmpty { body["apiKey"] = key }
    defer {
      busy = false
      key = ""
    }
    do {
      apply(try await workspace.call("/v1/assistant/settings", "PUT", body))
      status = "Connection saved."
    } catch { status = error.localizedDescription }
  }
}
