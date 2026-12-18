import { config as loadEnv } from "dotenv";
import { defineConfig } from "prisma/config";

// Same precedence as Next: .env.local wins over .env (dotenv never overrides a variable already set).
loadEnv({ path: ".env.local", quiet: true });
loadEnv({ quiet: true });

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // An empty URL keeps `prisma generate` working without a database; migrate commands fail clearly.
    // Migrations need a direct connection: a pooled URL (PgBouncer, transaction mode) breaks
    // Prisma's advisory locks, so prefer the unpooled URL when the host provides one.
    url: process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL ?? "",
  },
});
