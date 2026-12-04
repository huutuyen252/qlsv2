import type { Config } from "drizzle-kit";
import * as dotenv from "dotenv";

dotenv.config();

const databaseUrl = process.env.DATABASE_URL?.trim();
const sqlHost = process.env.SQL_HOST?.trim();
const sqlDbName = process.env.SQL_DB_NAME?.trim();
const sqlPort = process.env.SQL_PORT ? Number(process.env.SQL_PORT) : 5432;
const user = (process.env.SQL_ADMIN_USER || process.env.SQL_USER || "").trim();
const password = (process.env.SQL_ADMIN_PASSWORD || process.env.SQL_PASSWORD || "").trim();
const ssl = process.env.SQL_SSL === "true";

if (!databaseUrl) {
  if (!sqlHost) {
    throw new Error("DATABASE_URL or SQL_HOST must be set in environment variables.");
  }
  if (!sqlDbName) {
    throw new Error("DATABASE_URL or SQL_DB_NAME must be set in environment variables.");
  }
  if (!user) {
    throw new Error("SQL_ADMIN_USER or SQL_USER must be set in environment variables.");
  }
  if (!password) {
    throw new Error("SQL_ADMIN_PASSWORD or SQL_PASSWORD must be set in environment variables.");
  }
}

const config: Config = {
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: databaseUrl
    ? { url: databaseUrl }
    : {
        host: sqlHost!,
        port: sqlPort,
        user,
        password,
        database: sqlDbName!,
        ssl,
      },
  verbose: true,
};

export default config;


