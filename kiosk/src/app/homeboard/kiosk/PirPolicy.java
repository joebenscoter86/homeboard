package app.homeboard.kiosk;

/**
 * The rules for presence sensing: which PIR kinds exist, which are implemented and which keycodes
 * are accepted. Plain Java, no Android imports, so it is tested on the host. {@link PirSource} does
 * the Android work with these answers. The level a presence wake sets is DarkPolicy.wakeLevel.
 */
public final class PirPolicy {
  public enum Kind {
    KEY("key"), GETEVENT("getevent"), SYSFS("sysfs"), NONE("none");

    private final String wire;

    Kind(String wire) {
      this.wire = wire;
    }

    public String wireName() {
      return wire;
    }
  }

  public static final int MAX_KEYCODE = 767; // Linux KEY_MAX is 0x2ff; Android key codes are lower

  private PirPolicy() {}

  /** Exact (case-sensitive) match on the wire name; null for anything else, including null. */
  public static Kind parseKind(String name) {
    if (name == null) return null;
    for (Kind k : Kind.values()) {
      if (k.wire.equals(name)) return k;
    }
    return null;
  }

  /** A key or scan code the sensor reports, 1..767. */
  public static boolean validKeycode(int code) {
    return code >= 1 && code <= MAX_KEYCODE;
  }

  /** The path rule for a kind (see {@link BridgePolicy#validPirPath}). */
  public static boolean validPath(Kind kind, String path) {
    return kind != null && BridgePolicy.validPirPath(kind.wire, path);
  }

  /** Only touch runs in v1: every saved kind runs as none. */
  public static boolean implemented(Kind kind) {
    return kind == Kind.NONE;
  }

  /** The kind that actually runs for a saved one (null, unknown or not implemented gives none). */
  public static Kind effectiveKind(Kind saved) {
    return saved != null && implemented(saved) ? saved : Kind.NONE;
  }

  /** The health value: none for the none kind, ok while a source runs, error after repeated failures. */
  public static String health(Kind effective, boolean running, boolean failed) {
    if (effective == Kind.NONE) return "none";
    return failed ? "error" : running ? "ok" : "error";
  }
}
