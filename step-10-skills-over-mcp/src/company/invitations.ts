import { env } from "cloudflare:workers";
import { createAuth, type AuthEnv } from "../auth/create-auth";
import { AdminRequiredError, currentRole, type Tenant } from "../tenant/tenant";

// Company membership changes use Better Auth's organization data model through
// its database adapter, inside this request's tenant context. The plugin's HTTP
// endpoints expect a signed-in browser session, not the connector's OAuth token,
// so the tools call the adapter directly after checking the caller's current
// admin role from D1. No script or tool accepts another company's ID: the
// organization comes only from the verified tenant context.

export class CompanyActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompanyActionError";
  }
}

type OrganizationAdapter = Awaited<ReturnType<typeof createAuth>["$context"]>["adapter"];

type InvitationRow = {
  id: string;
  email: string;
  role: string;
  organizationId: string;
  inviterId: string;
  status: string;
  expiresAt: Date | string;
  createdAt: Date | string;
};

export type InvitationSummary = {
  id: string;
  email: string;
  role: "member";
  status: "pending";
  expiresAt: string;
};

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

function hasAdminRole(role: string): boolean {
  return role.split(",").map((part) => part.trim()).includes("admin");
}

async function contextFor(tenant: Tenant, action: string): Promise<OrganizationAdapter> {
  if (!env.AUTH_DB) throw new Error("AUTH_DB is not configured.");
  const role = await currentRole(env.AUTH_DB, tenant.userId, tenant.orgId);
  if (role !== "admin") throw new AdminRequiredError(action);
  const auth = createAuth(env as AuthEnv);
  const context = await auth.$context;
  return context.adapter;
}

export async function inviteMember(tenant: Tenant, emailInput: string): Promise<InvitationSummary> {
  const email = emailInput.trim().toLowerCase();
  const adapter = await contextFor(tenant, "invite members");

  const user = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "email", value: email }],
  });
  if (user) {
    const existingMember = await adapter.findOne<{ id: string }>({
      model: "member",
      where: [
        { field: "organizationId", value: tenant.orgId },
        { field: "userId", value: user.id },
      ],
    });
    if (existingMember) {
      throw new CompanyActionError("That email address is already a member of your company.");
    }
  }

  const pending = await adapter.findMany<InvitationRow>({
    model: "invitation",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "email", value: email },
      { field: "status", value: "pending" },
    ],
    limit: 20,
  });
  const now = new Date();
  if (pending.some((invite) => new Date(invite.expiresAt).getTime() > now.getTime())) {
    throw new CompanyActionError("That email address already has a pending invitation to your company.");
  }

  const created = await adapter.create<InvitationRow>({
    model: "invitation",
    data: {
      email,
      role: "member",
      organizationId: tenant.orgId,
      inviterId: tenant.userId,
      status: "pending",
      expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
      createdAt: now,
    },
  });

  return {
    id: created.id,
    email: created.email,
    role: "member",
    status: "pending",
    expiresAt: toIso(created.expiresAt),
  };
}

export async function removeMember(tenant: Tenant, emailInput: string): Promise<{ email: string }> {
  const email = emailInput.trim().toLowerCase();
  const adapter = await contextFor(tenant, "remove members");

  const user = await adapter.findOne<{ id: string }>({
    model: "user",
    where: [{ field: "email", value: email }],
  });
  if (!user) {
    throw new CompanyActionError("No member with that email address is in your company.");
  }
  const member = await adapter.findOne<{ id: string; userId: string; role: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: tenant.orgId },
      { field: "userId", value: user.id },
    ],
  });
  if (!member) {
    throw new CompanyActionError("No member with that email address is in your company.");
  }
  if (member.userId === tenant.userId) {
    throw new CompanyActionError("You cannot remove yourself. Ask another company admin to remove you.");
  }
  if (hasAdminRole(member.role)) {
    const members = await adapter.findMany<{ id: string; role: string }>({
      model: "member",
      where: [{ field: "organizationId", value: tenant.orgId }],
      limit: 1000,
    });
    const admins = members.filter((row) => hasAdminRole(row.role)).length;
    if (admins <= 1) {
      throw new CompanyActionError("A company must keep at least one admin.");
    }
  }

  await adapter.delete({
    model: "member",
    where: [{ field: "id", value: member.id }],
  });
  return { email };
}
