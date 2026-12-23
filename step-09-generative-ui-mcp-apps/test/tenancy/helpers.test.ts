import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { noteKey, tenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant/keys";
import {
  bindingForTier,
  createTenantRouter,
  TenantDatabaseUnavailableError,
} from "../../src/tenant/router";
import type { Tenant } from "../../src/tenant/tenant";

describe("tenant-scoped helpers", () => {
  const tenant: Tenant = {
    userId: "user_1",
    orgId: "org_1",
    role: "member",
    tier: "shared",
  };

  it("builds KV keys that start with the company", () => {
    expect(tenantKey(tenant, "settings")).toBe("org:org_1:settings");
    expect(tenantKey(tenant, "user", tenant.userId, "draft")).toBe("org:org_1:user:user_1:draft");
    // The note key format from earlier steps is preserved.
    expect(noteKey(tenant, "note_abc")).toBe("org:org_1:user:user_1:note:note_abc");
    expect(tenantKey(tenant, "settings")).not.toBe(
      tenantKey({ ...tenant, orgId: "org_2" }, "settings"),
    );
  });

  it("refuses to build a key without a company or with an empty part", () => {
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow(/orgId/);
    expect(() => tenantKey(tenant, "settings", "")).toThrow(/empty/);
  });

  it("builds Durable Object names per user inside the company", () => {
    expect(tenantObjectName(tenant)).toBe("org:org_1:user:user_1");
    expect(tenantObjectName(tenant)).not.toBe(
      tenantObjectName({ ...tenant, userId: "user_2" }),
    );
    expect(() => tenantObjectName({ ...tenant, userId: "" })).toThrow(/userId/);
  });

  it("builds a tenant envelope for background work and rejects missing fields", () => {
    expect(tenantEnvelope(tenant, "req_1")).toEqual({
      orgId: "org_1",
      userId: "user_1",
      requestId: "req_1",
    });
    expect(() => tenantEnvelope(tenant, "")).toThrow(/requestId/);
  });
});

describe("tenant router", () => {
  it("chooses the shared binding for shared companies and the enterprise binding for dedicated ones", () => {
    expect(bindingForTier("shared")).toBe("HYPERDRIVE");
    expect(bindingForTier("enterprise")).toBe("HYPERDRIVE_ENTERPRISE");
  });

  it("fails clearly when the chosen binding is not configured", async () => {
    const router = createTenantRouter({});
    const tenant: Tenant = {
      userId: "user_1",
      orgId: "org_1",
      role: "admin",
      tier: "shared",
    };
    await expect(router.withTenant(tenant, async () => "never")).rejects.toBeInstanceOf(
      TenantDatabaseUnavailableError,
    );
  });

  it("routes an enterprise tenant through HYPERDRIVE_ENTERPRISE, not the shared binding", async () => {
    const real = env.HYPERDRIVE;
    if (!real) throw new Error("HYPERDRIVE binding is required for router tests.");
    // The shared binding points at a closed port, so enterprise succeeds only if
    // the router selected HYPERDRIVE_ENTERPRISE. This proves the tier changes the
    // connection, even though local tests reuse one Postgres database.
    const wrongShared = { connectionString: "postgresql://nobody:bad@127.0.0.1:1/nope" };
    const router = createTenantRouter({
      HYPERDRIVE: wrongShared,
      HYPERDRIVE_ENTERPRISE: real,
    });

    const enterprise: Tenant = {
      userId: "user_1",
      orgId: "org_enterprise",
      role: "admin",
      tier: "enterprise",
    };
    const result = await router.withTenant(enterprise, async (client) => {
      const reply = await client.query<{ value: number }>("SELECT 1 AS value");
      return reply.rows[0]?.value;
    });
    expect(result).toBe(1);

    const shared: Tenant = {
      userId: "user_1",
      orgId: "org_shared",
      role: "admin",
      tier: "shared",
    };
    await expect(
      router.withTenant(shared, async (client) => client.query("SELECT 1")),
    ).rejects.toThrow();
  });
});
