package com.firelater.workspace;

import android.net.Uri;
import android.text.Html;
import android.text.SpannableStringBuilder;
import android.text.style.ImageSpan;
import android.text.style.URLSpan;
import java.util.Locale;
import java.util.regex.Pattern;
import org.commonmark.parser.Parser;
import org.commonmark.renderer.html.HtmlRenderer;

/** Renders stored HTML and plain/Markdown records as native text spans. */
final class RecordBody {
  private static final Pattern HTML_TAG = Pattern.compile(
      "</?(?:p|div|span|br|strong|em|b|i|u|s|del|ins|mark|sup|sub|h[1-6]|ol|ul|li|dl|dt|dd|a|pre|code|blockquote|table|thead|tbody|tr|td|th|img|script|style|iframe|svg|form)(?=[\\s/>])",
      Pattern.CASE_INSENSITIVE);
  private static final Pattern HIDDEN = Pattern.compile(
      "<(script|style|iframe|svg|form|object|template|head)\\b[^>]*>.*?</\\1\\s*>",
      Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
  private static final java.util.Set<String> LINK_SCHEMES = new java.util.HashSet<>(
      java.util.Arrays.asList("https", "http", "mailto", "tel"));
  private static final Parser MARKDOWN = Parser.builder().build();
  private static final HtmlRenderer HTML =
      HtmlRenderer.builder().escapeHtml(true).sanitizeUrls(true).softbreak("<br>").build();

  static CharSequence render(String source) {
    String fragment = HTML_TAG.matcher(source).find()
        ? HIDDEN.matcher(source).replaceAll("")
        : HTML.render(MARKDOWN.parse(source));
    // The platform parser makes spans and never receives a network image loader.
    SpannableStringBuilder text = new SpannableStringBuilder(
        Html.fromHtml(fragment, Html.FROM_HTML_MODE_COMPACT, null, null));
    for (ImageSpan image : text.getSpans(0, text.length(), ImageSpan.class)) {
      int start = text.getSpanStart(image), end = text.getSpanEnd(image);
      text.removeSpan(image);
      text.delete(start, end);
    }
    for (URLSpan link : text.getSpans(0, text.length(), URLSpan.class)) {
      String scheme = Uri.parse(link.getURL()).getScheme();
      if (scheme == null || !LINK_SCHEMES
          .contains(scheme.toLowerCase(Locale.ROOT))) text.removeSpan(link);
    }
    while (text.length() > 0 && text.charAt(text.length() - 1) == '\n')
      text.delete(text.length() - 1, text.length());
    return text;
  }

  private RecordBody() {}
}
