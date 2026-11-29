// Alerts reach Joe through ntfy.sh. A pattern adapted from another project, with
// the Resend email channel dropped: ntfy is the only one here. Messages carry no household data, and
// the topic is the secret that addresses the phone, so it is never logged.

/** Sends a message; true if it got through. Never rejects. */
export type AlertFn = (title: string, message: string) => Promise<boolean>;

export interface AlertConfig {
  /** The ntfy topic (a Worker secret). Without one, nothing is sent and every call returns false. */
  ntfyTopic?: string;
  fetchImpl?: typeof fetch;
}

/** Longest the cron waits for ntfy, so a hung request cannot hold a run open. */
const NTFY_TIMEOUT_MS = 10_000;

function redact(text: string, secret: string): string {
  return text.split(secret).join('[secret]');
}

export function makeAlert(cfg: AlertConfig): AlertFn {
  const fetchImpl = cfg.fetchImpl ?? fetch;
  const topic = cfg.ntfyTopic;
  return async (title, message) => {
    if (!topic) {
      console.warn('[alert:no-channel]', title, message);
      return false;
    }
    try {
      const res = await fetchImpl(`https://ntfy.sh/${topic}`, {
        method: 'POST',
        body: message,
        headers: { Title: title, Priority: 'high', Tags: 'warning' },
        signal: AbortSignal.timeout(NTFY_TIMEOUT_MS),
      });
      if (!res.ok) console.error('[alert:ntfy]', title, res.status);
      return res.ok;
    } catch (err) {
      // The request URL holds the topic, and an error message can quote the URL.
      console.error('[alert:failed]', title, redact(err instanceof Error ? err.message : String(err), topic));
      return false;
    }
  };
}
