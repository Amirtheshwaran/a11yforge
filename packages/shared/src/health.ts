/** What `GET /health` says. It is public, so it has no settings, keys or paths in it. */
export interface ApiHealth {
  status: "ok";
  service: "a11yforge-api";
  /** `A11YFORGE_VERSION`, which says what was deployed. Null when it is not set. */
  version: string | null;
  /** Whether the server has a key for a model, which only a live repair needs. */
  modelConfigured: boolean;
  dataDirWritable: boolean;
  /** Whether a live repair needs the passcode of whoever runs the server. */
  runPasscodeRequired: boolean;
  /** Live repairs that can still be started today, by UTC. */
  runsRemainingToday: number;
}
