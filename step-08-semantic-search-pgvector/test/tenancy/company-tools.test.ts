import { describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import {
  callToolAs,
  readReply,
  signInNewUser,
  type ToolReply,
} from "../helpers";
import { errorText, markEnterprise } from "./fixtures";

function errorReply(reply: ToolReply): string {
  expect(reply.result.isError).toBe(true);
  return reply.result.content[0].text;
}

async function verifyEmail(userId: string): Promise<void> {
  await env.AUTH_DB!.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?')
    .bind(userId)
    .run();
}

async function acceptInvitationRequest(
  invitationId: string,
  cookieHeader?: string,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return exports.default.fetch(
    new Request("https://example.com/accept-invitation", {
      method: "POST",
      headers,
      body: new URLSearchParams({ id: invitationId }).toString(),
    }),
  );
}

describe("company directory and settings", () => {
  it("lists only the companies the user belongs to and marks the active one", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const adminReply = await readReply(
      await callToolAs(admin, 1, "list_my_companies", {}),
    );
    const adminCompanies = adminReply.result.structuredContent?.companies as {
      id: string;
      name: string;
      active: boolean;
    }[];
    expect(adminCompanies).toHaveLength(1);
    expect(adminCompanies[0]?.id).toBe(admin.orgId);
    expect(adminCompanies[0]?.active).toBe(true);
    expect(adminCompanies[0]?.name.length).toBeGreaterThan(0);

    const memberReply = await readReply(
      await callToolAs(member, 2, "list_my_companies", {}),
    );
    const memberCompanies = memberReply.result.structuredContent?.companies as {
      id: string;
      active: boolean;
    }[];
    expect(memberCompanies).toHaveLength(2);
    expect(memberCompanies.filter((c) => c.active).map((c) => c.id)).toEqual([admin.orgId]);
    const otherCompanies = memberCompanies.filter((c) => !c.active).map((c) => c.id);
    expect(otherCompanies).toHaveLength(1);
    expect(otherCompanies[0]).not.toBe(admin.orgId);
    expect(memberReply.result.structuredContent?.count).toBe(2);
  });

  it("reads and updates settings with per-company KV caching, clearing on update", async () => {
    const admin = await signInNewUser();
    const other = await signInNewUser();
    await markEnterprise(other.orgId);

    const first = await readReply(
      await callToolAs(admin, 1, "get_company_settings", {}),
    );
    expect(first.result.isError).toBeUndefined();
    expect(first.result.structuredContent?.settings).toEqual({
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: "0.00",
    });
    expect(first.result.structuredContent?.source).toBe("database");

    const second = await readReply(
      await callToolAs(admin, 2, "get_company_settings", {}),
    );
    expect(second.result.structuredContent?.source).toBe("cache");
    const cacheKey = `org:${admin.orgId}:settings`;
    expect(await env.learn_mcp_step_08_notes.get(cacheKey, "text")).toContain('"USD"');

    const updated = await readReply(
      await callToolAs(admin, 3, "update_company_settings", {
        currency: "EUR",
        fiscalYearStart: 4,
        salesThreshold: 1234.5,
      }),
    );
    expect(updated.result.isError).toBeUndefined();
    expect(updated.result.structuredContent?.settings).toEqual({
      currency: "EUR",
      fiscalYearStart: 4,
      salesThreshold: "1234.50",
    });
    // Update cleared the cache, so the next read comes from the database and reloads it.
    expect(await env.learn_mcp_step_08_notes.get(cacheKey)).toBeNull();
    const afterUpdate = await readReply(
      await callToolAs(admin, 4, "get_company_settings", {}),
    );
    expect(afterUpdate.result.structuredContent?.settings).toEqual({
      currency: "EUR",
      fiscalYearStart: 4,
      salesThreshold: "1234.50",
    });
    expect(afterUpdate.result.structuredContent?.source).toBe("database");
    const cachedAgain = await readReply(
      await callToolAs(admin, 5, "get_company_settings", {}),
    );
    expect(cachedAgain.result.structuredContent?.source).toBe("cache");

    // The other company, on the dedicated tier, keeps its own defaults and cache key.
    const otherSettings = await readReply(
      await callToolAs(other, 6, "get_company_settings", {}),
    );
    expect(otherSettings.result.structuredContent?.settings).toEqual({
      currency: "USD",
      fiscalYearStart: 1,
      salesThreshold: "0.00",
    });
    expect(otherSettings.result.structuredContent?.source).toBe("database");
    expect(await env.learn_mcp_step_08_notes.get(`org:${other.orgId}:settings`, "text")).not.toContain(
      "EUR",
    );

    const otherUpdated = await readReply(
      await callToolAs(other, 7, "update_company_settings", { currency: "GBP" }),
    );
    expect(otherUpdated.result.structuredContent?.settings).toEqual({
      currency: "GBP",
      fiscalYearStart: 1,
      salesThreshold: "0.00",
    });
    const adminStill = await readReply(
      await callToolAs(admin, 8, "get_company_settings", {}),
    );
    expect(adminStill.result.structuredContent?.settings).toEqual({
      currency: "EUR",
      fiscalYearStart: 4,
      salesThreshold: "1234.50",
    });
  });

  it("refuses settings updates from members and from a demoted admin", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });

    const memberRead = await readReply(
      await callToolAs(member, 1, "get_company_settings", {}),
    );
    expect(memberRead.result.isError).toBeUndefined();

    const memberUpdate = await readReply(
      await callToolAs(member, 2, "update_company_settings", { currency: "PKR" }),
    );
    expect(errorReply(memberUpdate)).toMatch(/^403 Forbidden/);
    expect(memberUpdate.result.structuredContent).toBeUndefined();

    // Demote the admin in D1. The next request resolves the role fresh from the
    // membership table, so the old admin token can no longer change settings.
    await env.AUTH_DB!.prepare(
      'UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind("member", admin.orgId, admin.userId)
      .run();
    const demotedUpdate = await readReply(
      await callToolAs(admin, 3, "update_company_settings", { currency: "CAD" }),
    );
    expect(errorReply(demotedUpdate)).toMatch(/^403 Forbidden/);

    const unchanged = await readReply(
      await callToolAs(member, 4, "get_company_settings", {}),
    );
    expect(unchanged.result.structuredContent?.settings?.currency).toBe("USD");
  });
});

describe("company invitations and member removal", () => {
  it("invites through Better Auth's adapter, sends no email, and accepts only for the matching verified user", async () => {
    const admin = await signInNewUser();
    const inviteeEmail = `invitee-${crypto.randomUUID()}@example.com`;
    const invitee = await signInNewUser({ email: inviteeEmail });
    const other = await signInNewUser();
    await verifyEmail(other.userId);

    const invited = await readReply(
      await callToolAs(admin, 1, "invite_member", { email: inviteeEmail }),
    );
    expect(invited.result.isError).toBeUndefined();
    const invitation = invited.result.structuredContent?.invitation as {
      id: string;
      email: string;
      role: string;
      status: string;
      expiresAt: string;
      acceptUrl: string;
    };
    expect(invitation.email).toBe(inviteeEmail);
    expect(invitation.role).toBe("member");
    expect(invitation.status).toBe("pending");
    expect(invitation.acceptUrl).toBe(
      `https://example.com/accept-invitation?id=${encodeURIComponent(invitation.id)}`,
    );
    expect(invited.result.content[0].text).toContain("No email was sent");

    // A second invitation for the same pending address is refused.
    const duplicate = await readReply(
      await callToolAs(admin, 2, "invite_member", { email: inviteeEmail }),
    );
    expect(errorReply(duplicate)).toContain("already has a pending invitation");

    // A member cannot invite.
    const member = await signInNewUser({ joinCompany: admin.orgId });
    const memberInvite = await readReply(
      await callToolAs(member, 3, "invite_member", {
        email: `nope-${crypto.randomUUID()}@example.com`,
      }),
    );
    expect(errorReply(memberInvite)).toMatch(/^403 Forbidden/);

    // An unauthenticated acceptance is refused with a sign-in instruction.
    const unauthenticated = await acceptInvitationRequest(invitation.id);
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.text()).toContain("Sign in to this server first");

    // An unverified account cannot accept, even with the right email.
    const unverified = await acceptInvitationRequest(invitation.id, invitee.cookieHeader);
    expect(unverified.status).toBe(403);
    expect(await unverified.text()).toContain("Verify your email address");

    await verifyEmail(invitee.userId);

    // A different verified user cannot accept someone else's invitation.
    const wrongUser = await acceptInvitationRequest(invitation.id, other.cookieHeader);
    expect(wrongUser.status).toBe(403);
    expect(await wrongUser.text()).toContain("different email address");
    const wrongMembership = await env.AUTH_DB!.prepare(
      'SELECT "id" FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind(admin.orgId, other.userId)
      .first();
    expect(wrongMembership).toBeNull();

    // The matching verified user accepts and becomes a member.
    const accepted = await acceptInvitationRequest(invitation.id, invitee.cookieHeader);
    expect(accepted.status).toBe(200);
    expect(await accepted.text()).toContain("Invitation accepted");
    const membership = await env.AUTH_DB!.prepare(
      'SELECT "role" FROM "member" WHERE "organizationId" = ? AND "userId" = ?',
    )
      .bind(admin.orgId, invitee.userId)
      .first<{ role: string }>();
    expect(membership?.role).toBe("member");

    const membersReply = await readReply(
      await callToolAs(admin, 4, "list_company_members", {}),
    );
    const members = membersReply.result.structuredContent?.members as { userId: string }[];
    expect(members.map((m) => m.userId)).toContain(invitee.userId);

    // A used invitation cannot be accepted again.
    const reused = await acceptInvitationRequest(invitation.id, invitee.cookieHeader);
    expect(reused.status).toBe(404);
    expect(await reused.text()).toContain("no longer available");
  });

  it("removes members only for admins, keeps admins from removing themselves, and blocks the removed member", async () => {
    const admin = await signInNewUser();
    const member = await signInNewUser({ joinCompany: admin.orgId });
    const secondMember = await signInNewUser({ joinCompany: admin.orgId });

    const memberRemove = await readReply(
      await callToolAs(member, 1, "remove_member", { email: secondMember.email }),
    );
    expect(errorReply(memberRemove)).toMatch(/^403 Forbidden/);

    const selfRemove = await readReply(
      await callToolAs(admin, 2, "remove_member", { email: admin.email }),
    );
    expect(errorReply(selfRemove)).toContain("cannot remove yourself");

    const missing = await readReply(
      await callToolAs(admin, 3, "remove_member", { email: "nobody@example.com" }),
    );
    expect(errorReply(missing)).toContain("No member with that email address");

    const removed = await readReply(
      await callToolAs(admin, 4, "remove_member", { email: member.email }),
    );
    expect(removed.result.isError).toBeUndefined();
    expect(removed.result.structuredContent).toEqual({ email: member.email });

    // The removed member's existing token is refused on the very next call.
    const blocked = await callToolAs(member, 5, "list_notes", { limit: 5 });
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as { error: string }).error).toBe("forbidden");

    const membersAfter = await readReply(
      await callToolAs(admin, 6, "list_company_members", {}),
    );
    const ids = (
      membersAfter.result.structuredContent?.members as { userId: string }[]
    ).map((m) => m.userId);
    expect(ids).not.toContain(member.userId);
    expect(ids).toContain(secondMember.userId);
  });
});
