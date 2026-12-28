import { withDatabaseUrls } from "../../src/db/urls";

test("addresses are built from a host's parts, with any password", () => {
  const e = withDatabaseUrls({ DATABASE_HOST: "db", DATABASE_NAME: "support", APP_DATABASE_PASSWORD: "a+/b=@", SYSTEM_DATABASE_PASSWORD: "s", OLD_DATABASE_HOST: "old" });
  expect(e.APP_DATABASE_URL).toBe("postgres://support_app:a%2B%2Fb%3D%40@db/support");
  expect(e.OLD_SYSTEM_DATABASE_URL).toBe("postgres://support_system:s@old/support");
  expect(e.OWNER_DATABASE_URL).toBeUndefined();
});

test("without a host's parts, the addresses stay as they are", () => {
  expect(withDatabaseUrls({ APP_DATABASE_URL: "postgres://x" })).toEqual({ APP_DATABASE_URL: "postgres://x" });
});
