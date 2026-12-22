import SwiftUI

let tide = Color(red: 0.03, green: 0.43, blue: 0.41)
let deep = Color(red: 0.045, green: 0.15, blue: 0.21)

@main
struct FireLaterApp: App {
  @StateObject private var workspace = Workspace()
  var body: some Scene {
    WindowGroup {
      Group {
        if let session = workspace.session {
          WorkQueue().id(session.api.absoluteString + session.tenant + session.name)
            .sheet(isPresented: $workspace.assistantVisible) { AssistantView() }
        } else {
          SignIn()
        }
      }.environmentObject(workspace).tint(tide)
    }
  }
}

struct SignIn: View {
  @EnvironmentObject var workspace: Workspace
  @State private var api =
    UserDefaults.standard.string(forKey: "apiOrigin") ?? "http://127.0.0.1:3001"
  @State private var web = UserDefaults.standard.string(forKey: "webOrigin") ?? ""
  @State private var tenant = UserDefaults.standard.string(forKey: "workspace") ?? ""
  @State private var email = ""
  @State private var password = ""
  @State private var busy = false
  @State private var error = ""
  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(alignment: .leading, spacing: 10) {
            Image(systemName: "flame.fill").font(.title).foregroundStyle(.mint)
            Text("FireLater").font(.largeTitle.bold()).foregroundStyle(.white)
            Text("Service operations workspace").foregroundStyle(.white.opacity(0.82))
          }.padding(.vertical, 12)
        }.listRowBackground(deep)
        Section("Sign in") {
          TextField("Organization", text: $tenant).textContentType(.organizationName)
            .accessibilityIdentifier("tenant")
          TextField("Email address", text: $email).textContentType(.username).keyboardType(
            .emailAddress
          ).accessibilityIdentifier("email")
          SecureField("Password", text: $password).textContentType(.password)
            .accessibilityIdentifier("password")
        }
        Section("Workspace connection") {
          TextField("API origin", text: $api).keyboardType(.URL).accessibilityIdentifier("api")
          TextField("Web origin (optional)", text: $web).keyboardType(.URL)
        }
        if !error.isEmpty { Text(error).foregroundStyle(.red) }
        Button {
          busy = true
          error = ""
          Task {
            do {
              try await workspace.login(
                api, web: web, tenant: tenant, email: email, password: password)
              UserDefaults.standard.set(api, forKey: "apiOrigin")
              UserDefaults.standard.set(web, forKey: "webOrigin")
              UserDefaults.standard.set(tenant, forKey: "workspace")
              password = ""
            } catch { self.error = error.localizedDescription }
            busy = false
          }
        } label: {
          HStack {
            Text(busy ? "Signing in…" : "Sign in").bold()
            Spacer()
            Image(systemName: "arrow.right")
          }
        }.disabled(busy || tenant.isEmpty || email.isEmpty || password.isEmpty)
          .accessibilityIdentifier("signIn")
      }.textInputAutocapitalization(.never).autocorrectionDisabled()
    }
  }
}

struct AssistantButton: View {
  @EnvironmentObject var workspace: Workspace
  var body: some View {
    Button {
      workspace.assistantVisible = true
    } label: {
      Label("Ask FireLater", systemImage: "sparkles")
    }.accessibilityIdentifier("assistant")
  }
}

func readable(_ value: String) -> String {
  value.replacingOccurrences(of: "_", with: " ").capitalized
}
