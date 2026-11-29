package app.homeboard.kiosk;

import android.util.Log;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import android.os.SystemClock;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * A long-lived `su 0 sh`, for the few root operations night mode needs. This is the most sensitive
 * file in the app, so it has typed operations only: no method takes a command. A write builds its
 * command with {@link DarkPolicy#backlightWriteCommand}, which accepts only a path that passes
 * BridgePolicy.validBacklightPath and a value of 0..65535. This class relies on that builder (a
 * null command is refused) and doesn't check the path or value again.
 * Every wait is bounded; on any failure the process is destroyed and the next call starts a new one.
 * Never call it on the main thread (Darkness runs it on its own executor).
 */
final class RootShell {
  static final long PROBE_TIMEOUT_MS = 3000;
  static final long WRITE_TIMEOUT_MS = 3000;
  private static final String EOF_MARK = "hb-eof";

  private Process proc;
  private OutputStream stdin;
  private BlockingQueue<String> lines;
  private boolean probed;
  private boolean probeOk;
  private long probeAt;

  /**
   * True if `su 0 sh -c id` reports uid=0 within 3 s. A success is remembered; a failure is
   * retried after DarkPolicy.REPROBE_MS (one slow probe at boot must not last for weeks).
   */
  synchronized boolean available() {
    if (DarkPolicy.shouldProbe(probed, probeOk, probeAt, SystemClock.elapsedRealtime())) {
      return availableFresh();
    }
    return probeOk;
  }

  /** Probes now, whatever was remembered. */
  synchronized boolean availableFresh() {
    probeOk = probe();
    probed = true;
    probeAt = SystemClock.elapsedRealtime();
    return probeOk;
  }

  /** Writes a value to a backlight node as root and waits for the shell's answer. */
  synchronized boolean writeBacklight(String path, int value) {
    String cmd = DarkPolicy.backlightWriteCommand(path, value);
    if (cmd == null) {
      Log.w(Darkness.TAG, "RootShell: refused a backlight write (bad path or value)");
      return false;
    }
    try {
      if (!ensureShell()) return false;
      lines.clear();
      stdin.write((cmd + "\n").getBytes("UTF-8"));
      stdin.flush();
      long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(WRITE_TIMEOUT_MS);
      while (true) {
        long left = deadline - System.nanoTime();
        if (left <= 0) break;
        String line = lines.poll(left, TimeUnit.NANOSECONDS);
        if (line == null) break;
        if (line.equals(DarkPolicy.OK_MARK)) return true;
        if (line.equals(DarkPolicy.FAIL_MARK)) {
          Log.w(Darkness.TAG, "RootShell: backlight write was refused by the kernel");
          return false;
        }
        if (line.equals(EOF_MARK)) break;
      }
      Log.w(Darkness.TAG, "RootShell: no answer from su, restarting it next time");
    } catch (IOException e) {
      Log.w(Darkness.TAG, "RootShell: write failed", e);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
    close();
    return false;
  }

  synchronized void close() {
    Process p = proc;
    proc = null;
    stdin = null;
    lines = null;
    if (p != null) p.destroy();
  }

  private boolean ensureShell() {
    if (proc != null && alive(proc)) return true;
    close();
    try {
      final Process p = new ProcessBuilder("su", "0", "sh").redirectErrorStream(true).start();
      final BlockingQueue<String> q = new LinkedBlockingQueue<String>();
      Thread reader = new Thread(new Runnable() {
        @Override
        public void run() {
          try {
            BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream(), "UTF-8"));
            String l;
            while ((l = r.readLine()) != null) q.offer(l);
          } catch (IOException ignored) {
            // The process ended or was destroyed.
          }
          q.offer(EOF_MARK);
        }
      }, "RootShell-reader");
      reader.setDaemon(true);
      reader.start();
      proc = p;
      stdin = p.getOutputStream();
      lines = q;
      return true;
    } catch (IOException e) {
      Log.w(Darkness.TAG, "RootShell: could not start su", e);
      return false;
    }
  }

  private static boolean alive(Process p) {
    try {
      p.exitValue();
      return false;
    } catch (IllegalThreadStateException running) {
      return true;
    }
  }

  private static boolean probe() {
    Process p = null;
    try {
      p = new ProcessBuilder("su", "0", "sh", "-c", "id").redirectErrorStream(true).start();
      final InputStream in = p.getInputStream();
      final StringBuilder out = new StringBuilder();
      final CountDownLatch done = new CountDownLatch(1);
      Thread t = new Thread(new Runnable() {
        @Override
        public void run() {
          try {
            byte[] buf = new byte[256];
            int n;
            while ((n = in.read(buf)) > 0 && out.length() < 1024) {
              synchronized (out) {
                out.append(new String(buf, 0, n, "UTF-8"));
                if (out.indexOf("uid=0") >= 0) break; // seen; don't wait for su to close stdout
              }
            }
          } catch (IOException ignored) {
            // Destroyed by the timeout below.
          }
          done.countDown();
        }
      }, "RootShell-probe");
      t.setDaemon(true);
      t.start();
      boolean finished = done.await(PROBE_TIMEOUT_MS, TimeUnit.MILLISECONDS);
      String text;
      synchronized (out) {
        text = out.toString();
      }
      boolean ok = text.contains("uid=0");
      if (!ok && !finished) {
        Log.w(Darkness.TAG, "RootShell: su probe timed out after " + PROBE_TIMEOUT_MS + " ms");
      }
      return ok;
    } catch (IOException e) {
      Log.i(Darkness.TAG, "RootShell: su is not available (" + e.getMessage() + ")");
      return false;
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      return false;
    } finally {
      if (p != null) p.destroy();
    }
  }
}
