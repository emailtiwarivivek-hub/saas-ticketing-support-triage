type Settings = Record<string, string | undefined>;

/** Hosts generate passwords, not whole addresses. With DATABASE_HOST set, the addresses of our three database users are built from their parts. */
export function withDatabaseUrls(e: Settings): Settings {
  const url = (host: string | undefined, user: string, password: string | undefined) =>
    host && password && `postgres://support_${user}:${encodeURIComponent(password)}@${host}/${e.DATABASE_NAME}`;
  const built = {
    OWNER_DATABASE_URL: url(e.DATABASE_HOST, "owner", e.OWNER_DATABASE_PASSWORD),
    APP_DATABASE_URL: url(e.DATABASE_HOST, "app", e.APP_DATABASE_PASSWORD),
    SYSTEM_DATABASE_URL: url(e.DATABASE_HOST, "system", e.SYSTEM_DATABASE_PASSWORD),
    // After a restore, see the runbook.
    OLD_APP_DATABASE_URL: url(e.OLD_DATABASE_HOST, "app", e.APP_DATABASE_PASSWORD),
    OLD_SYSTEM_DATABASE_URL: url(e.OLD_DATABASE_HOST, "system", e.SYSTEM_DATABASE_PASSWORD),
  };
  return { ...e, ...Object.fromEntries(Object.entries(built).filter(([, v]) => v)) };
}
