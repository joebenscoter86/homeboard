// Cron expressions. These must match `triggers.crons` in wrangler.jsonc exactly:
// `scheduled()` switches on `controller.cron`, which is the configured string verbatim.
export const CRON_SYNC = '*/2 * * * *';   // calendar sync, every 2 minutes
export const CRON_HEALTH = '*/5 * * * *'; // frame health and alert evaluation, every 5 minutes
