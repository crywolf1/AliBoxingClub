const { Pool } = require("pg");

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not available in this process environment.");
    process.exitCode = 1;
    return;
  }

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
    max: 1,
    ssl: process.env.PGSSLMODE === "require" ? { rejectUnauthorized: false } : undefined,
  });

  try {
    const result = await pool.query(`
      SELECT current_database() AS database_name,
             current_user AS database_user,
             to_regclass('public.app_documents') IS NOT NULL AS app_table_exists
    `);
    const info = result.rows[0];
    console.log("PostgreSQL connection: OK");
    console.log(`Database: ${info.database_name}`);
    console.log(`Database user: ${info.database_user}`);
    console.log(`public.app_documents exists: ${info.app_table_exists ? "yes" : "no"}`);
  } catch (error) {
    console.error("PostgreSQL connection: FAILED");
    console.error(`Error code: ${error.code || "unknown"}`);
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Diagnostic failed:", error.message);
  process.exitCode = 1;
});
