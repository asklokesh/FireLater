package com.firelater.workspace;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import org.junit.Test;

public class ConnectionTest {
  @Test
  public void acceptsSecureOriginsAndTheEmulatorBridge() throws Exception {
    assertEquals("http://10.0.2.2:3101", SessionApi.origin(" http://10.0.2.2:3101/ "));
    assertEquals("https://service.example.test", SessionApi.origin("https://service.example.test"));
  }

  @Test
  public void rejectsUnsafeSchemesAndNonOriginInputBeforeSendingCredentials() {
    for (String input :
        new String[] {
          "http://service.example.test",
          "https://user:secret@service.example.test",
          "https://service.example.test/path",
          "https://service.example.test/?key=value",
          "https://service.example.test/#fragment",
          "file:///tmp/workspace",
          "//service.example.test"
        }) {
      assertThrows(input, Exception.class, () -> SessionApi.origin(input));
    }
  }
}
