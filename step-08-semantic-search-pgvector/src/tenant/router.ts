import { Pool, type Client } from "pg";
import { forTenant, type Tenant, type TenantTier } from "./tenant";

// The only place that turns a tenant context into a database connection.
// Tools call TenantDatabase.withTenant() and never know whether the company is
// on the shared database or on its own dedicated one.
//
//   shared     -> env.HYPERDRIVE            (shared Neon branch, forced RLS)
//   enterprise -> env.HYPERDRIVE_ENTERPRISE (the company's own Neon database)

export type TenantDatabaseBinding = "HYPERDRIVE" | "HYPERDRIVE_ENTERPRISE";

export type HyperdriveConnection = { connectionString: string };

export type TenantRouterEnv = {
  HYPERDRIVE?: HyperdriveConnection;
  HYPERDRIVE_ENTERPRISE?: HyperdriveConnection;
};

export interface TenantDatabase {
  withTenant<T>(tenant: Tenant, fn: (client: Client) => Promise<T>): Promise<T>;
}

export class TenantDatabaseUnavailableError extends Error {
  constructor(readonly binding: TenantDatabaseBinding) {
    super(`The tenant database binding ${binding} is not configured.`);
    this.name = "TenantDatabaseUnavailableError";
  }
}

export function bindingForTier(tier: TenantTier): TenantDatabaseBinding {
  return tier === "enterprise" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";
}

// One router per /mcp request. A Workers request owns its sockets and the runtime
// closes them when the request ends, so pools are created lazily inside this
// router and never shared across requests. We deliberately do not call pool.end():
// pg-cloudflare reports a rejected socket read ("This socket has been closed")
// when a pool is ended while a connection is still reading, which surfaces as an
// unhandled rejection in the Workers runtime.
export function createTenantRouter(env: TenantRouterEnv): TenantDatabase {
  const pools = new Map<TenantDatabaseBinding, Pool>();

  function poolFor(binding: TenantDatabaseBinding): Pool {
    const existing = pools.get(binding);
    if (existing) return existing;
    const hyperdrive = env[binding];
    if (!hyperdrive) throw new TenantDatabaseUnavailableError(binding);
    const pool = new Pool({
      connectionString: hyperdrive.connectionString,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
    });
    pools.set(binding, pool);
    return pool;
  }

  return {
    async withTenant<T>(tenant: Tenant, fn: (client: Client) => Promise<T>): Promise<T> {
      const binding = bindingForTier(tenant.tier);
      return await forTenant(poolFor(binding), tenant, fn);
    },
  };
}
