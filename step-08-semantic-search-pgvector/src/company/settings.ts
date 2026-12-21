import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Client } from "pg";
import { AdminRequiredError, currentRole, type Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import { tenantKey } from "../tenant/keys";

// Per-company settings live in Neon (public.company_settings) under forced RLS
// and are cached in Workers KV under org:<orgId>:settings. The KV key is built
// only with tenantKey(), so two companies can never share a cache entry.

export const CompanySettings = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("Three-letter uppercase ISO 4217 currency code."),
  fiscalYearStart: z.number().int().min(1).max(12).describe("Month the fiscal year starts, 1 (January) to 12 (December)."),
  salesThreshold: z.string().regex(/^\d+\.\d{2}$/).describe("Sales threshold in the company currency, as a decimal string with two places."),
});
export type CompanySettings = z.infer<typeof CompanySettings>;

export const CompanySettingsUpdate = z.object({
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "currency must be a three-letter uppercase ISO code, such as USD.")
    .optional(),
  fiscalYearStart: z
    .number()
    .int("fiscalYearStart must be a whole month number from 1 to 12.")
    .min(1, "fiscalYearStart must be between 1 and 12.")
    .max(12, "fiscalYearStart must be between 1 and 12.")
    .optional(),
  salesThreshold: z
    .number()
    .min(0, "salesThreshold must be zero or more.")
    .max(1_000_000_000, "salesThreshold must be 1 billion or less.")
    .optional(),
});
export type CompanySettingsUpdate = z.infer<typeof CompanySettingsUpdate>;

export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  currency: "USD",
  fiscalYearStart: 1,
  salesThreshold: "0.00",
};

const SETTINGS_TTL_SECONDS = 300;

function settingsCacheKey(tenant: Tenant): string {
  return tenantKey(tenant, "settings");
}

function moneyString(value: string | number): string {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) throw new Error("company_settings.sales_threshold is invalid.");
  return numeric.toFixed(2);
}

async function readSettingsRow(client: Client, tenant: Tenant): Promise<CompanySettings> {
  const result = await client.query<{
    currency: string;
    fiscal_year_start: number;
    sales_threshold: string;
  }>(
    `SELECT currency, fiscal_year_start, sales_threshold::text AS sales_threshold
       FROM public.company_settings
      WHERE org_id = current_setting('app.tenant_id', true)`,
  );
  const row = result.rows[0];
  if (!row) return { ...DEFAULT_COMPANY_SETTINGS };
  return CompanySettings.parse({
    currency: row.currency,
    fiscalYearStart: Number(row.fiscal_year_start),
    salesThreshold: moneyString(row.sales_threshold),
  });
}

async function readCachedSettings(tenant: Tenant): Promise<CompanySettings | null> {
  try {
    const raw = await env.learn_mcp_step_08_notes.get(settingsCacheKey(tenant), "text");
    if (raw === null) return null;
    const parsed = CompanySettings.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch (err) {
    console.error(`${settingsCacheKey(tenant)}: company settings cache read failed:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

async function writeCachedSettings(tenant: Tenant, settings: CompanySettings): Promise<void> {
  try {
    await env.learn_mcp_step_08_notes.put(settingsCacheKey(tenant), JSON.stringify(settings), {
      expirationTtl: SETTINGS_TTL_SECONDS,
    });
  } catch (err) {
    console.error(`${settingsCacheKey(tenant)}: company settings cache write failed:`, err instanceof Error ? err.message : String(err));
  }
}

export async function getCompanySettings(
  db: TenantDatabase,
  tenant: Tenant,
): Promise<{ settings: CompanySettings; source: "cache" | "database" }> {
  const cached = await readCachedSettings(tenant);
  if (cached) return { settings: cached, source: "cache" };

  const settings = await db.withTenant(tenant, (client) => readSettingsRow(client, tenant));
  await writeCachedSettings(tenant, settings);
  return { settings, source: "database" };
}

export async function updateCompanySettings(
  db: TenantDatabase,
  tenant: Tenant,
  update: CompanySettingsUpdate,
): Promise<CompanySettings> {
  if (!env.AUTH_DB) throw new Error("AUTH_DB is not configured.");
  // Authority is re-checked right before the write, so a removed or demoted admin
  // cannot finish an update with a token issued before the change.
  const role = await currentRole(env.AUTH_DB, tenant.userId, tenant.orgId);
  if (role !== "admin") throw new AdminRequiredError("update company settings");

  const next = await db.withTenant(tenant, async (client) => {
    const current = await readSettingsRow(client, tenant);
    const merged = CompanySettings.parse({
      currency: update.currency ?? current.currency,
      fiscalYearStart: update.fiscalYearStart ?? current.fiscalYearStart,
      salesThreshold:
        update.salesThreshold !== undefined ? update.salesThreshold.toFixed(2) : current.salesThreshold,
    });
    await client.query(
      `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
       VALUES (current_setting('app.tenant_id', true), $1, $2, $3::numeric, now())
       ON CONFLICT (org_id) DO UPDATE
         SET currency = EXCLUDED.currency,
             fiscal_year_start = EXCLUDED.fiscal_year_start,
             sales_threshold = EXCLUDED.sales_threshold,
             updated_at = now()`,
      [merged.currency, merged.fiscalYearStart, merged.salesThreshold],
    );
    return merged;
  });

  // Clear the cache after the commit so the next read reloads the new values.
  try {
    await env.learn_mcp_step_08_notes.delete(settingsCacheKey(tenant));
  } catch (err) {
    console.error(`${settingsCacheKey(tenant)}: company settings cache clear failed:`, err instanceof Error ? err.message : String(err));
  }
  return next;
}
