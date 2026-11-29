package app.homeboard.kiosk;

/** Suppresses presence events that arrive within windowMs of the last emitted one. */
public class PresenceDebouncer {
  private final long windowMs;
  private boolean emittedBefore = false;
  private long lastEmitMs;

  public PresenceDebouncer(long windowMs) {
    this.windowMs = windowMs;
  }

  public boolean shouldEmit(long nowMs) {
    if (emittedBefore && nowMs - lastEmitMs < windowMs) return false;
    emittedBefore = true;
    lastEmitMs = nowMs;
    return true;
  }
}
