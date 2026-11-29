export interface Env {
  DB: D1Database; PHOTOS: R2Bucket; ASSETS: Fetcher; IMAGES?: ImagesBinding;
  GOOGLE_SA_KEY_JSON: string;         // secret
  ACCESS_TEAM_DOMAIN: string; ACCESS_AUD: string; DEV_BYPASS_ACCESS?: string;
  ACCESS_ALLOWED_EMAILS?: string;     // optional var or secret: comma-separated emails allowed past Access
  ALERT_NTFY_TOPIC?: string;          // secret
  APP_VERSION: string;                // var, e.g. "0.1.0"
}
export type AppEnv = { Bindings: Env; Variables: { identity: string; deviceId: string } };
