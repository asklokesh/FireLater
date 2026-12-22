package com.firelater.workspace;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.view.WindowInsets;
import android.view.inputmethod.InputMethodManager;
import android.widget.*;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONObject;

public class WorkspaceActivity extends Activity {
  static final int NAVY = Color.rgb(16, 44, 59),
      TEAL = Color.rgb(6, 104, 99),
      PAPER = Color.rgb(244, 247, 248);
  static final int INK = Color.rgb(19, 43, 56), MUTED = Color.rgb(73, 95, 104);
  private final ExecutorService io = Executors.newSingleThreadExecutor();
  private SessionApi api;
  private SharedPreferences preferences;
  private LinearLayout root, body, nav;
  private final JSONArray history = new JSONArray();
  private String screen = "", filter = "all", lastScreen = "queue";
  private int revision = 0;
  private JSONObject selected;
  private boolean sending;

  @Override
  public void onCreate(Bundle state) {
    super.onCreate(state);
    getWindow()
        .setFlags(
            android.view.WindowManager.LayoutParams.FLAG_SECURE,
            android.view.WindowManager.LayoutParams.FLAG_SECURE);
    preferences = getSharedPreferences("connection", MODE_PRIVATE);
    api = new SessionApi(this);
    if (api.signedIn()) queue();
    else login();
  }

  @Override
  public void onDestroy() {
    io.shutdownNow();
    super.onDestroy();
  }

  @Override
  public void onBackPressed() {
    if (screen.equals("detail")) queue();
    else if (screen.equals("settings")) chat();
    else if (screen.equals("assistant")) {
      if (lastScreen.equals("detail") && selected != null) detail(selected);
      else queue();
    } else super.onBackPressed();
  }

  private int dp(int v) {
    return Math.round(getResources().getDisplayMetrics().density * v);
  }

  private GradientDrawable shape(int color, int radius) {
    GradientDrawable drawable = new GradientDrawable();
    drawable.setColor(color);
    drawable.setCornerRadius(dp(radius));
    return drawable;
  }

  private LinearLayout column() {
    LinearLayout group = new LinearLayout(this);
    group.setOrientation(LinearLayout.VERTICAL);
    return group;
  }

  private TextView label(LinearLayout parent, CharSequence text, int sp, int color, boolean bold) {
    TextView view = new TextView(this);
    view.setText(text);
    if (text instanceof android.text.Spanned &&
        ((android.text.Spanned) text).getSpans(0, text.length(), android.text.style.URLSpan.class).length > 0)
      view.setMovementMethod(android.text.method.LinkMovementMethod.getInstance());
    view.setTextSize(sp);
    view.setTextColor(color);
    if (bold) view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
    view.setPadding(0, dp(5), 0, dp(5));
    parent.addView(view);
    return view;
  }

  private LinearLayout card() {
    LinearLayout frame = column();
    frame.setPadding(dp(16), dp(9), dp(16), dp(13));
    frame.setBackground(shape(Color.WHITE, 14));
    LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(-1, -2);
    layout.bottomMargin = dp(12);
    body.addView(frame, layout);
    return frame;
  }

  private Button action(LinearLayout parent, String title, boolean primary, Runnable click) {
    Button button = new Button(this);
    button.setText(title);
    button.setAllCaps(false);
    button.setTextColor(primary ? Color.WHITE : TEAL);
    button.setTextSize(15);
    button.setMinHeight(dp(46));
    button.setBackground(shape(primary ? TEAL : Color.rgb(228, 242, 239), 10));
    button.setOnClickListener(v -> click.run());
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
    params.topMargin = dp(7);
    parent.addView(button, params);
    return button;
  }

  private EditText field(LinearLayout parent, String name, String value, int type) {
    label(parent, name, 13, MUTED, true);
    EditText input = new EditText(this);
    input.setSingleLine(true);
    input.setInputType(type);
    input.setText(value);
    input.setHint(name);
    input.setContentDescription(name);
    input.setTextColor(INK);
    input.setSaveEnabled(false);
    parent.addView(input);
    return input;
  }

  private void page(String id, String title, String subtitle) {
    revision++;
    screen = id;
    root = column();
    root.setBackgroundColor(NAVY);
    root.setOnApplyWindowInsetsListener(
        (view, insets) -> {
          int bottom = insets.getSystemWindowInsetBottom();
          if (android.os.Build.VERSION.SDK_INT >= 30)
            bottom =
                insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.ime()).bottom;
          view.setPadding(
              insets.getSystemWindowInsetLeft(),
              insets.getSystemWindowInsetTop(),
              insets.getSystemWindowInsetRight(),
              bottom);
          return insets;
        });
    LinearLayout heading = column();
    heading.setPadding(dp(20), dp(12), dp(20), dp(14));
    label(
        heading,
        api.signedIn() ? "FireLater   /   " + api.tenant() : "FireLater",
        15,
        Color.rgb(127, 238, 205),
        true);
    label(heading, title, 29, Color.WHITE, true);
    if (!subtitle.isEmpty()) label(heading, subtitle, 14, Color.rgb(207, 226, 230), false);
    root.addView(heading);
    ScrollView scroll = new ScrollView(this);
    scroll.setFillViewport(true);
    scroll.setBackgroundColor(PAPER);
    body = column();
    body.setPadding(dp(16), dp(16), dp(16), dp(20));
    scroll.addView(body);
    root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1f));
    if (api.signedIn()) {
      nav = new LinearLayout(this);
      nav.setBackgroundColor(Color.WHITE);
      nav.setPadding(dp(4), dp(3), dp(4), dp(3));
      navItem("My work", this::queue);
      navItem(
          "Ask FireLater",
          () -> {
            if (!screen.equals("assistant") && !screen.equals("settings")) lastScreen = screen;
            chat();
          });
      navItem("Account", this::account);
      root.addView(nav);
    }
    setContentView(root);
  }

  private void navItem(String text, Runnable click) {
    Button button = new Button(this);
    button.setText(text);
    button.setAllCaps(false);
    button.setTextSize(13);
    button.setTextColor(TEAL);
    button.setBackgroundColor(Color.WHITE);
    button.setOnClickListener(v -> click.run());
    nav.addView(button, new LinearLayout.LayoutParams(0, dp(50), 1));
  }

  private <T> void work(Callable<T> operation, Consumer<T> success) {
    int current = revision;
    io.submit(
        () -> {
          try {
            T result = operation.call();
            runOnUiThread(
                () -> {
                  if (!isDestroyed() && revision == current) success.accept(result);
                });
          } catch (Exception e) {
            runOnUiThread(
                () -> {
                  if (isDestroyed() || revision != current) return;
                  sending = false;
                  if (!api.signedIn() && !screen.equals("login")) login();
                  new AlertDialog.Builder(this)
                      .setTitle("Workspace message")
                      .setMessage(
                          e.getMessage() == null
                              ? "The workspace could not complete this operation."
                              : e.getMessage())
                      .setPositiveButton("OK", null)
                      .show();
                  for (int i = 0; i < body.getChildCount(); i++) enableButtons(body.getChildAt(i));
                });
          }
        });
  }

  private void enableButtons(View v) {
    if (v instanceof Button) v.setEnabled(true);
    if (v instanceof android.view.ViewGroup group)
      for (int i = 0; i < group.getChildCount(); i++) enableButtons(group.getChildAt(i));
  }

  private void account() {
    new AlertDialog.Builder(this)
        .setTitle(api.tenant())
        .setMessage("Signed in to your FireLater workspace.")
        .setNegativeButton("Close", null)
        .setPositiveButton(
            "Sign out",
            (d, w) ->
                work(
                    () -> {
                      api.logout();
                      return true;
                    },
                    done -> {
                      while (history.length() > 0) history.remove(0);
                      selected = null;
                      login();
                    }))
        .show();
  }

  private static String value(EditText view) {
    return view.getText().toString();
  }

  private void keyboardAway() {
    View current = getCurrentFocus();
    if (current != null)
      ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE))
          .hideSoftInputFromWindow(current.getWindowToken(), 0);
  }

  private void login() {
    page("login", "Sign in", "Use your organization and work email.");
    LinearLayout form = card();
    EditText tenant =
        field(form, "Organization", preferences.getString("tenant", ""), InputType.TYPE_CLASS_TEXT);
    EditText email =
        field(
            form,
            "Email address",
            "",
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
    EditText password =
        field(
            form,
            "Password",
            "",
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    LinearLayout connection = card();
    EditText endpoint =
        field(
            connection,
            "API origin",
            preferences.getString("api", "http://10.0.2.2:3001"),
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    EditText web =
        field(
            connection,
            "Web origin (optional)",
            preferences.getString("web", ""),
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    Button button = action(body, "Sign in", true, () -> {});
    button.setOnClickListener(
        v -> {
          String url = value(endpoint).trim(),
              site = value(web).trim(),
              slug = value(tenant).trim(),
              address = value(email).trim(),
              secret = value(password);
          if (slug.isEmpty() || address.isEmpty() || secret.isEmpty()) {
            Toast.makeText(this, "Enter organization, email and password.", Toast.LENGTH_SHORT)
                .show();
            return;
          }
          button.setEnabled(false);
          keyboardAway();
          work(
              () -> {
                api.login(url, site, slug, address, secret);
                return true;
              },
              done -> {
                password.setText("");
                preferences
                    .edit()
                    .putString("api", url)
                    .putString("web", site)
                    .putString("tenant", slug)
                    .apply();
                queue();
              });
        });
  }

  private static String readable(String s) {
    return s.replace('_', ' ');
  }

  private void queue() {
    page("queue", "My work", "Assigned issues, service requests and changes.");
    LinearLayout controls = card();
    String[] filters = {"all", "issue", "request", "change"};
    action(
        controls,
        "Work type · " + readable(filter),
        false,
        () ->
            new AlertDialog.Builder(this)
                .setTitle("Work type")
                .setItems(
                    new String[] {"All work", "Issues", "Requests", "Changes"},
                    (d, which) -> {
                      filter = filters[which];
                      queue();
                    })
                .show());
    action(controls, "Refresh work", false, this::queue);
    loadWork(1);
  }

  private void loadWork(int number) {
    String path = "/v1/my-work?type=" + filter + "&page=" + number;
    TextView loader = label(body, "Loading work…", 14, MUTED, false);
    work(
        () -> api.call(path),
        json -> {
          body.removeView(loader);
          JSONArray records = json.optJSONArray("items");
          if (records == null || records.length() == 0) {
            label(card(), "No assigned work", 18, INK, true);
            return;
          }
          for (int i = 0; i < records.length(); i++) {
            JSONObject row = records.optJSONObject(i);
            if (row == null) continue;
            LinearLayout box = card();
            label(box, row.optString("reference"), 13, TEAL, true);
            label(box, row.optString("title"), 18, INK, true);
            label(
                box,
                readable(row.optString("priority")) + " · " + readable(row.optString("status")),
                14,
                MUTED,
                false);
            box.setContentDescription(row.optString("reference") + " " + row.optString("title"));
            box.setFocusable(true);
            box.setOnClickListener(v -> detail(row));
          }
          if (number * json.optInt("limit", 25) < json.optInt("total")) {
            Button more = action(body, "Load more", false, () -> {});
            more.setOnClickListener(
                v -> {
                  body.removeView(more);
                  loadWork(number + 1);
                });
          }
        });
  }

  private String recordPath(JSONObject row) throws Exception {
    String kind = row.getString("kind");
    if (!(kind.equals("issue") || kind.equals("request") || kind.equals("change")))
      throw new Exception("Unrecognized work type.");
    return "/v1/" + kind + "s/" + UUID.fromString(row.getString("id"));
  }

  private static boolean contains(JSONArray array, String value) {
    if (array != null)
      for (int i = 0; i < array.length(); i++) if (value.equals(array.optString(i))) return true;
    return false;
  }

  private void detail(JSONObject row) {
    selected = row;
    page("detail", row.optString("reference"), row.optString("title"));
    work(
        () -> {
          String path = recordPath(row);
          return SessionApi.object(
              "detail",
              api.call(path),
              "comments",
              api.call(path + "/comments").optJSONArray("data"),
              "me",
              api.call("/v1/auth/me"));
        },
        result -> {
          JSONObject item = result.optJSONObject("detail"), me = result.optJSONObject("me");
          if (item == null || me == null) return;
          LinearLayout info = card();
          label(info, readable(item.optString("status")), 20, INK, true);
          label(info, "Priority · " + readable(row.optString("priority")), 14, TEAL, true);
          if (!item.isNull("description"))
            label(
                info,
                RecordBody.render(item.optString("description")),
                15,
                MUTED,
                false);
          String kind = row.optString("kind");
          boolean staffComment = contains(me.optJSONArray("roles"), "admin") ||
              contains(me.optJSONArray("permissions"), kind + "s:update");
          if (staffComment || (kind.equals("change") && contains(me.optJSONArray("permissions"), "changes:read"))) {
            LinearLayout entry = card();
            EditText draft =
                field(
                    entry,
                    "Add a comment",
                    "",
                    InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            CheckBox internal = new CheckBox(this);
            if (staffComment) {
              internal.setText("Internal note");
              entry.addView(internal);
            }
            Button post = action(entry, "Post comment", true, () -> {});
            post.setOnClickListener(
                v -> {
                  String text = value(draft).trim();
                  if (text.isEmpty() || text.length() > 5000) {
                    draft.setError("Enter a comment of up to 5000 characters.");
                    return;
                  }
                  boolean internalNote = staffComment && internal.isChecked();
                  post.setEnabled(false);
                  keyboardAway();
                  work(
                      () ->
                          api.call(
                              recordPath(row) + "/comments",
                              "POST",
                              SessionApi.object("content", text, "isInternal", internalNote)),
                      sent -> detail(row));
                });
          }
          LinearLayout activity = card();
          label(activity, "Activity", 18, INK, true);
          JSONArray comments = result.optJSONArray("comments");
          if (comments == null || comments.length() == 0)
            label(activity, "No comments yet", 14, MUTED, false);
          if (comments != null)
            for (int i = 0; i < comments.length(); i++) {
              JSONObject c = comments.optJSONObject(i);
              if (c == null) continue;
              label(activity, c.optString("user_name", "Workspace member"), 12, TEAL, true);
              if (c.optBoolean("is_internal")) label(activity, "Internal note", 12, MUTED, true);
              label(
                  activity,
                  RecordBody.render(c.optString("content")),
                  15,
                  INK,
                  false);
            }
        });
  }

  private void chat() {
    sending = false;
    page("assistant", "Ask FireLater", "Workspace assistant");
    action(body, "Provider settings", false, this::settings);
    if (history.length() == 0) {
      LinearLayout card = card();
      label(card, "How can I help?", 22, INK, true);
      label(card, "Ask about your workspace or check your assigned work.", 15, MUTED, false);
      action(card, "Summarize my work", false, () -> send("Summarize my work"));
    }
    for (int i = 0; i < history.length(); i++) {
      JSONObject line = history.optJSONObject(i);
      if (line == null) continue;
      LinearLayout turn = card();
      label(turn, line.optString("role").equals("user") ? "You" : "FireLater", 13, TEAL, true);
      label(turn, line.optString("content"), 16, INK, false);
      JSONArray links = line.optJSONArray("links");
      if (!api.web().isEmpty() && links != null)
        for (int j = 0; j < links.length(); j++) {
          JSONObject link = links.optJSONObject(j);
          if (link == null) continue;
          String path = link.optString("href");
          if (path.startsWith("/")
              && !path.startsWith("//")
              && !path.contains("%")
              && !path.contains("..")
              && !path.contains("\\")) {
            action(
                turn,
                link.optString("label", "Open workspace"),
                false,
                () -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(api.web() + path))));
          }
        }
      JSONObject proposal = line.optJSONObject("proposal");
      if (proposal != null) {
        label(turn, "Review workspace change", 17, INK, true);
        label(
            turn,
            proposal.optString("method") + " " + proposal.optString("path"),
            14,
            MUTED,
            false);
        if (proposal.has("body")) label(turn, proposal.optString("body"), 13, MUTED, false);
        action(turn, "Confirm change", true, () -> decide(line, proposal, "confirm"));
        action(turn, "Cancel change", false, () -> decide(line, proposal, "cancel"));
      }
    }
    LinearLayout composer = card();
    EditText input =
        field(
            composer,
            "Message the assistant",
            "",
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
    action(
        composer,
        "Send message",
        true,
        () -> {
          String text = value(input).trim();
          if (!text.isEmpty() && text.length() <= 4000) send(text);
        });
  }

  private void send(String text) {
    if (sending) return;
    try {
      history.put(SessionApi.object("role", "user", "content", text));
    } catch (Exception invalid) {
      return;
    }
    keyboardAway();
    chat();
    sending = true;
    JSONArray messages = new JSONArray();
    int first = history.length(), remaining = 24000;
    for (int i = history.length() - 1; i >= Math.max(0, history.length() - 16); i--) {
      int size = Math.min(4000, history.optJSONObject(i).optString("content").length());
      if (size > remaining) break;
      remaining -= size;
      first = i;
    }
    try {
      for (int i = first; i < history.length(); i++) {
        JSONObject line = history.optJSONObject(i);
        String content = line.optString("content");
        messages.put(
            SessionApi.object(
                "role",
                line.optString("role"),
                "content",
                content.substring(0, Math.min(4000, content.length()))));
      }
    } catch (Exception invalid) {
      sending = false;
      return;
    }
    label(body, "Working…", 14, MUTED, false);
    work(
        () -> {
          String lower = text.toLowerCase(Locale.ROOT);
          if (lower.equals("summarize my work")
              || lower.equals("my work")
              || lower.equals("show my work")) {
            JSONObject work = api.call("/v1/my-work");
            JSONObject counts = work.optJSONObject("counts");
            if (counts == null) counts = new JSONObject();
            return SessionApi.object(
                "message",
                "You have "
                    + work.optInt("total")
                    + " assigned work items. Issues: "
                    + counts.optInt("issue")
                    + ", requests: "
                    + counts.optInt("request")
                    + ", changes: "
                    + counts.optInt("change")
                    + ".");
          }
          return api.call(
              "/v1/assistant/chat",
              "POST",
              SessionApi.object("messages", messages, "pathname", "/my-work"));
        },
        this::reply);
  }

  private void reply(JSONObject response) {
    try {
      String content = response.optString("message");
      if (response.has("privateAction") && api.web().isEmpty())
        content += "\nOpen your web workspace to complete the private form.";
      JSONObject line = SessionApi.object("role", "assistant", "content", content);
      if (response.has("proposal")) line.put("proposal", response.get("proposal"));
      if (response.has("links")) line.put("links", response.get("links"));
      history.put(line);
    } catch (Exception invalid) {
      Toast.makeText(this, "Invalid assistant response", Toast.LENGTH_SHORT).show();
    }
    chat();
  }

  private void decide(JSONObject line, JSONObject proposal, String decision) {
    if (sending) return;
    sending = true;
    work(
        () ->
            api.call(
                "/v1/assistant/proposals/"
                    + UUID.fromString(proposal.getString("id"))
                    + "/"
                    + decision,
                "POST",
                null),
        response -> {
          line.remove("proposal");
          reply(response);
        });
  }

  private void settings() {
    page("settings", "Provider settings", "Workspace model connection");
    work(
        () -> api.call("/v1/assistant/settings"),
        result -> {
          String active =
              result.isNull("activeProvider") ? "None" : result.optString("activeProvider");
          label(card(), "Current provider · " + active, 16, INK, true);
          JSONArray providers = result.optJSONArray("providers");
          if (providers == null) return;
          for (int i = 0; i < providers.length(); i++) {
            JSONObject choice = providers.optJSONObject(i);
            if (choice == null) continue;
            String provider = choice.optString("provider");
            if (!(provider.equals("openai")
                || provider.equals("openrouter")
                || provider.equals("anthropic"))) continue;
            String name =
                provider.equals("openai")
                    ? "OpenAI"
                    : provider.equals("anthropic") ? "Claude" : "OpenRouter";
            LinearLayout option = card();
            label(option, name, 19, INK, true);
            label(
                option,
                choice.optBoolean("configured") ? "Key saved" : "No saved key",
                14,
                MUTED,
                false);
            action(option, "Configure " + name, false, () -> configure(choice, name));
          }
        });
  }

  private void configure(JSONObject choice, String name) {
    String provider = choice.optString("provider");
    boolean configured = choice.optBoolean("configured");
    page("settings", "Configure " + name, "Workspace model connection");
    LinearLayout form = card();
    EditText model = field(form, "Model ID", choice.optString("model"), InputType.TYPE_CLASS_TEXT);
    EditText key =
        field(
            form,
            configured ? "Replacement API key (optional)" : "API key",
            "",
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    action(
        form,
        "Save connection",
        true,
        () -> {
          String modelId = value(model).trim(), secret = value(key).trim();
          if (modelId.isEmpty() || !configured && secret.isEmpty()) {
            key.setError("Enter a model and API key.");
            return;
          }
          key.setText("");
          keyboardAway();
          work(
              () -> {
                JSONObject body = SessionApi.object("provider", provider, "model", modelId);
                if (!secret.isEmpty()) body.put("apiKey", secret);
                return api.call("/v1/assistant/settings", "PUT", body);
              },
              saved -> {
                Toast.makeText(this, "Connection saved", Toast.LENGTH_SHORT).show();
                settings();
              });
        });
    if (configured)
      action(
          form,
          "Disconnect",
          false,
          () ->
              new AlertDialog.Builder(this)
                  .setTitle("Disconnect " + name + "?")
                  .setNegativeButton("Cancel", null)
                  .setPositiveButton(
                      "Disconnect",
                      (d, w) ->
                          work(
                              () -> api.call("/v1/assistant/settings/" + provider, "DELETE", null),
                              done -> settings()))
                  .show());
    action(form, "Back to providers", false, this::settings);
  }
}
