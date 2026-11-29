package app.homeboard.kiosk;

import static app.homeboard.kiosk.AllTests.check;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * Guards for H2 and M3 that live outside the Java policy classes: the manifest, the network
 * security config, and MainActivity's source. Run from kiosk/ (test.sh does).
 */
public class ManifestTest {
  static final String A = "http://schemas.android.com/apk/res/android";

  static void run() {
    try {
      manifest();
      networkConfig();
      mainActivitySource();
    } catch (Exception e) {
      check("manifest tests ran (" + e + ")", false);
    }
  }

  private static Document parse(String path) throws Exception {
    DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
    f.setNamespaceAware(true);
    return f.newDocumentBuilder().parse(new File(path));
  }

  private static Element named(Document d, String tag, String name) {
    NodeList list = d.getElementsByTagName(tag);
    for (int i = 0; i < list.getLength(); i++) {
      Element e = (Element) list.item(i);
      if (name.equals(e.getAttributeNS(A, "name"))) return e;
    }
    return null;
  }

  private static boolean hasAction(Element component, String action) {
    NodeList list = component.getElementsByTagName("action");
    for (int i = 0; i < list.getLength(); i++) {
      if (action.equals(((Element) list.item(i)).getAttributeNS(A, "name"))) return true;
    }
    return false;
  }

  private static void manifest() throws Exception {
    Document d = parse("AndroidManifest.xml");
    Element main = named(d, "activity", ".MainActivity");
    check("manifest: MainActivity present", main != null);
    if (main != null) {
      check("manifest: MainActivity has no VIEW filter", !hasAction(main, "android.intent.action.VIEW"));
      check("manifest: MainActivity is the launcher", hasAction(main, "android.intent.action.MAIN"));
      check("manifest: MainActivity has one filter", main.getElementsByTagName("intent-filter").getLength() == 1);
      check("manifest: MainActivity has no data filter", main.getElementsByTagName("data").getLength() == 0);
    }
    Element cfg = named(d, "activity", ".ConfigActivity");
    check("manifest: ConfigActivity present", cfg != null);
    if (cfg != null) {
      check("manifest: ConfigActivity needs DUMP",
          "android.permission.DUMP".equals(cfg.getAttributeNS(A, "permission")));
      check("manifest: ConfigActivity exported for the shell", "true".equals(cfg.getAttributeNS(A, "exported")));
      check("manifest: ConfigActivity has no filter", cfg.getElementsByTagName("intent-filter").getLength() == 0);
      check("manifest: ConfigActivity shows nothing",
          "@android:style/Theme.NoDisplay".equals(cfg.getAttributeNS(A, "theme")));
    }
    Element home = named(d, "activity-alias", ".Home");
    check("manifest: Home alias present", home != null);
    if (home != null) {
      check("manifest: Home alias targets MainActivity", ".MainActivity".equals(home.getAttributeNS(A, "targetActivity")));
      check("manifest: Home alias off by default", "false".equals(home.getAttributeNS(A, "enabled")));
      check("manifest: Home alias has no VIEW filter", !hasAction(home, "android.intent.action.VIEW"));
    }
    // No other activity or alias may target MainActivity or take a VIEW link.
    int views = 0;
    for (String tag : new String[] {"activity", "activity-alias"}) {
      NodeList list = d.getElementsByTagName(tag);
      for (int i = 0; i < list.getLength(); i++) {
        if (hasAction((Element) list.item(i), "android.intent.action.VIEW")) views++;
      }
    }
    check("manifest: no component takes VIEW links", views == 0);
    Element app = (Element) d.getElementsByTagName("application").item(0);
    check("manifest: usesCleartextTraffic false", "false".equals(app.getAttributeNS(A, "usesCleartextTraffic")));
    check("manifest: network security config set",
        "@xml/network_security_config".equals(app.getAttributeNS(A, "networkSecurityConfig")));
  }

  private static void networkConfig() throws Exception {
    Document d = parse("res/xml/network_security_config.xml");
    Element base = (Element) d.getElementsByTagName("base-config").item(0);
    check("nsc: base-config present", base != null);
    if (base != null) {
      check("nsc: base-config blocks cleartext", "false".equals(base.getAttribute("cleartextTrafficPermitted")));
      boolean system = false, user = false;
      NodeList certs = base.getElementsByTagName("certificates");
      for (int i = 0; i < certs.getLength(); i++) {
        String src = ((Element) certs.item(i)).getAttribute("src");
        system |= "system".equals(src);
        user |= "user".equals(src);
      }
      check("nsc: system CAs trusted", system);
      check("nsc: user CAs trusted (2028 roots)", user);
    }
    NodeList configs = d.getElementsByTagName("domain-config");
    check("nsc: one domain-config", configs.getLength() == 1);
    if (configs.getLength() == 1) {
      Element dc = (Element) configs.item(0);
      check("nsc: domain-config allows cleartext", "true".equals(dc.getAttribute("cleartextTrafficPermitted")));
      NodeList domains = dc.getElementsByTagName("domain");
      check("nsc: one domain", domains.getLength() == 1);
      if (domains.getLength() == 1) {
        Element dom = (Element) domains.item(0);
        check("nsc: the domain is 127.0.0.1", "127.0.0.1".equals(dom.getTextContent().trim()));
        check("nsc: no subdomains", "false".equals(dom.getAttribute("includeSubdomains")));
      }
    }
  }

  /** MainActivity must read nothing from the intents any app can send it. */
  private static void mainActivitySource() throws Exception {
    String src = new String(Files.readAllBytes(new File("src/app/homeboard/kiosk/MainActivity.java").toPath()),
        StandardCharsets.UTF_8);
    String code = src.replaceAll("(?s)/\\*.*?\\*/", "").replaceAll("//[^\\n]*", "");
    check("source: MainActivity never calls getIntent()", !code.contains("getIntent("));
    Matcher m = Pattern.compile("(?s)protected void onNewIntent\\(Intent intent\\) \\{(.*?)\\n  \\}").matcher(code);
    check("source: onNewIntent found", m.find());
    if (m.find(0)) {
      String body = m.group(1).replace("super.onNewIntent(intent);", "").replace("setIntent(intent);", "");
      check("source: onNewIntent passes its intent to nothing else", !Pattern.compile("\\bintent\\b").matcher(body).find());
      check("source: onNewIntent applies the handed-over config", body.contains("config = takeConfig();"));
    }
    check("source: onCreate applies the handed-over config", code.contains("config = takeConfig();\n    applyDebugFlag(config);"));
    check("source: urlFrom uses kioskUrl", code.contains("BridgePolicy.kioskUrl(saved)")
        && code.contains("BridgePolicy.kioskUrl(data)") && !code.contains("BridgePolicy.acceptableUrl("));
  }
}
