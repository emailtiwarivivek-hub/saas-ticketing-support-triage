import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: ["./src/db/schema.ts", "./src/db/auth-schema.ts"],
  schemaFilter: ["app", "auth", "control"],
  out: "./drizzle",
});
