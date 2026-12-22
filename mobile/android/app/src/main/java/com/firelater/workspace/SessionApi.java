package com.firelater.workspace;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpCookie;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

final class SessionApi {
  private static final String ALIAS = "firelater.workspace.session";
  private final SharedPreferences storage;
  private JSONObject session;

  SessionApi(Context context) {
    storage = context.getSharedPreferences("identity", Context.MODE_PRIVATE);
    try {
      String payload = storage.getString("ciphertext", null);
      if (payload != null) {
        Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
        aes.init(
            Cipher.DECRYPT_MODE,
            deviceKey(),
            new GCMParameterSpec(128, decode(storage.getString("iv", ""))));
        session = new JSONObject(new String(aes.doFinal(decode(payload)), StandardCharsets.UTF_8));
      }
    } catch (Exception unavailable) {
      clear();
    }
  }

  boolean signedIn() {
    return session != null;
  }

  String tenant() {
    return session == null ? "" : session.optString("tenant");
  }

  String web() {
    return session == null ? "" : session.optString("web");
  }

  static JSONObject object(Object... pairs) throws Exception {
    JSONObject result = new JSONObject();
    for (int i = 0; i < pairs.length; i += 2) result.put((String) pairs[i], pairs[i + 1]);
    return result;
  }

  static String origin(String value) throws Exception {
    URI parsed = new URI(value.trim());
    String host = parsed.getHost(), scheme = parsed.getScheme();
    boolean local = "localhost".equals(host) || "127.0.0.1".equals(host) || "10.0.2.2".equals(host);
    if (host == null
        || host.isEmpty()
        || !("https".equals(scheme) || local && "http".equals(scheme))
        || parsed.getRawUserInfo() != null
        || parsed.getRawQuery() != null
        || parsed.getRawFragment() != null
        || !("".equals(parsed.getRawPath()) || "/".equals(parsed.getRawPath()))) {
      throw new Exception("Use an HTTPS origin or the local emulator API address.");
    }
    return new URI(parsed.getScheme(), parsed.getRawAuthority(), null, null, null).toString();
  }

  private static SecretKey deviceKey() throws Exception {
    KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
    keys.load(null);
    if (keys.containsAlias(ALIAS)) return (SecretKey) keys.getKey(ALIAS, null);
    KeyGenerator factory =
        KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
    factory.init(
        new KeyGenParameterSpec.Builder(
                ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build());
    return factory.generateKey();
  }

  private static byte[] decode(String text) {
    return Base64.decode(text, Base64.NO_WRAP);
  }

  private static String encode(byte[] bytes) {
    return Base64.encodeToString(bytes, Base64.NO_WRAP);
  }

  private void save(JSONObject next) throws Exception {
    Cipher aes = Cipher.getInstance("AES/GCM/NoPadding");
    aes.init(Cipher.ENCRYPT_MODE, deviceKey());
    byte[] data = aes.doFinal(next.toString().getBytes(StandardCharsets.UTF_8));
    if (!storage
        .edit()
        .putString("ciphertext", encode(data))
        .putString("iv", encode(aes.getIV()))
        .commit()) {
      throw new Exception("Could not save the session on this device.");
    }
    session = next;
  }

  private void clear() {
    session = null;
    storage.edit().remove("ciphertext").remove("iv").commit();
  }

  private static class HttpFailure extends Exception {
    final int status;

    HttpFailure(int status, String message) {
      super(message);
      this.status = status;
    }
  }

  private static class Reply {
    final JSONObject json;
    final String refresh;

    Reply(JSONObject json, String refresh) {
      this.json = json;
      this.refresh = refresh;
    }
  }

  private Reply exchange(
      String base, String path, String method, JSONObject body, String bearer, String cookie)
      throws Exception {
    if (!path.startsWith("/v1/")
        || path.contains("//")
        || path.contains("..")
        || path.contains("\\")) throw new Exception("Invalid workspace operation.");
    HttpURLConnection connection =
        (HttpURLConnection) new URI(base + path).toURL().openConnection();
    try {
      connection.setConnectTimeout(15000);
      connection.setReadTimeout(45000);
      connection.setInstanceFollowRedirects(false);
      connection.setUseCaches(false);
      connection.setRequestMethod(method);
      connection.setRequestProperty("Accept", "application/json");
      if (bearer != null) connection.setRequestProperty("Authorization", "Bearer " + bearer);
      if (cookie != null) connection.setRequestProperty("Cookie", "refreshToken=" + cookie);
      if (body != null) {
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/json");
        try (OutputStream os = connection.getOutputStream()) {
          os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }
      }
      int status = connection.getResponseCode();
      InputStream source = status < 400 ? connection.getInputStream() : connection.getErrorStream();
      JSONObject json = new JSONObject();
      if (source != null) {
        try (InputStream in = source;
            ByteArrayOutputStream out = new ByteArrayOutputStream()) {
          byte[] buffer = new byte[4096];
          int size;
          while ((size = in.read(buffer)) != -1) {
            if (out.size() + size > 4 * 1024 * 1024)
              throw new Exception("This workspace response is too large.");
            out.write(buffer, 0, size);
          }
          if (out.size() > 0) {
            try {
              json = new JSONObject(out.toString("UTF-8"));
            } catch (org.json.JSONException error) {
              if (status >= 200 && status < 300) throw new Exception("Invalid workspace response.");
            }
          }
        }
      }
      if (status < 200 || status >= 300)
        throw new HttpFailure(
            status, json.optString("message", "Workspace returned HTTP " + status + "."));
      String refresh = null;
      for (var entry : connection.getHeaderFields().entrySet()) {
        if (!"set-cookie".equalsIgnoreCase(entry.getKey())) continue;
        for (String header : entry.getValue()) {
          for (HttpCookie c : HttpCookie.parse(header))
            if (c.getName().equals("refreshToken")) refresh = c.getValue();
        }
      }
      return new Reply(json, refresh);
    } finally {
      connection.disconnect();
    }
  }

  void login(String endpoint, String web, String tenant, String email, String password)
      throws Exception {
    String base = origin(endpoint), slug = tenant.trim().toLowerCase(Locale.ROOT);
    String webOrigin = web.trim().isEmpty() ? "" : origin(web);
    Reply reply =
        exchange(
            base,
            "/v1/auth/login",
            "POST",
            object("tenant", slug, "email", email.trim(), "password", password),
            null,
            null);
    if (reply.refresh == null)
      throw new Exception("This workspace did not issue a refresh session.");
    save(
        object(
            "api",
            base,
            "web",
            webOrigin,
            "tenant",
            slug,
            "access",
            reply.json.getString("accessToken"),
            "refresh",
            reply.refresh));
  }

  JSONObject call(String path) throws Exception {
    return call(path, "GET", null);
  }

  synchronized JSONObject call(String path, String method, JSONObject body) throws Exception {
    if (session == null) throw new Exception("Please sign in to your workspace.");
    String base = session.getString("api");
    boolean revoke = path.equals("/v1/auth/logout");
    try {
      return exchange(
              base,
              path,
              method,
              body,
              session.getString("access"),
              revoke ? session.getString("refresh") : null)
          .json;
    } catch (HttpFailure initial) {
      if (initial.status != 401) throw initial;
      Reply refreshed;
      try {
        refreshed =
            exchange(
                base,
                "/v1/auth/refresh",
                "POST",
                object("tenant", tenant()),
                null,
                session.getString("refresh"));
      } catch (HttpFailure denied) {
        if (denied.status == 400 || denied.status == 401 || denied.status == 403) clear();
        throw denied;
      }
      if (refreshed.refresh == null) {
        clear();
        throw new Exception("Please sign in again.");
      }
      JSONObject next = new JSONObject(session.toString());
      next.put("access", refreshed.json.getString("accessToken")).put("refresh", refreshed.refresh);
      save(next);
      return exchange(
              base,
              path,
              method,
              body,
              session.getString("access"),
              revoke ? session.getString("refresh") : null)
          .json;
    }
  }

  void logout() {
    try {
      if (session != null) call("/v1/auth/logout", "POST", null);
    } catch (Exception offline) {
      /* Erase local credentials even when the server is unreachable. */
    } finally {
      clear();
    }
  }
}
