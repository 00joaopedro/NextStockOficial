// Read-only console probe. Never prints credentials, URLs, SQL text or customer data.
const { PrismaClient } = require('@prisma/client');
function configuration(raw, limit) {
  const url = new URL(raw);
  if (url.port === '6543') {
    url.searchParams.set('sslmode', 'require');
    url.searchParams.set('pgbouncer', 'true');
    const n = Number(limit || 1);
    url.searchParams.set(
      'connection_limit',
      String(Number.isSafeInteger(n) && n > 0 ? n : 1),
    );
  }
  return {
    url,
    summary: {
      transactionPooler: url.port === '6543',
      configuredClientLimit:
        url.searchParams.get('connection_limit') || 'driver-default',
      limitVariablePresent: limit !== undefined,
    },
  };
}
module.exports = { configuration };
if (require.main === module) {
  (async () => {
    const { url, summary } = configuration(
      process.env.DATABASE_URL,
      process.env.DATABASE_CONNECTION_LIMIT,
    );
    url.searchParams.set('connect_timeout', '5');
    url.searchParams.set('pool_timeout', '5');
    const db = new PrismaClient({ datasourceUrl: url.toString() });
    try {
      const started = performance.now();
      await db.$connect();
      const connectMs = performance.now() - started;
      const roundTripsMs = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        await db.$queryRaw`SELECT 1`;
        roundTripsMs.push(Math.round(performance.now() - t));
      }
      const stats =
        await db.$queryRaw`SELECT count(*)::int AS connections, count(*) FILTER (WHERE state='active')::int AS active_visible FROM pg_stat_activity WHERE datname=current_database()`;
      console.log(
        JSON.stringify(
          {
            configuration: summary,
            connectMs: Math.round(connectMs),
            roundTripsMs,
            visibleDatabaseConnections: stats[0],
            note: 'Round trips include network, pool waiting and database execution; this probe cannot separate them.',
          },
          null,
          2,
        ),
      );
    } finally {
      await db.$disconnect();
    }
  })().catch(() => {
    console.error(
      'Read-only latency probe failed. Check connectivity and database settings.',
    );
    process.exitCode = 1;
  });
}
