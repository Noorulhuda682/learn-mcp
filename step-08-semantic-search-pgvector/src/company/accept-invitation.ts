import { env } from "cloudflare:workers";
import { createAuth, type AuthEnv } from "../auth/create-auth";

// Invitations are accepted only in a signed-in browser session. The server sends
// no email, so the invitation ID is shared by the company admin out of band; the
// signed-in user's account email must match the invitation email and be verified.
// The connector's OAuth token cannot accept invitations.

type InvitationRow = {
  id: string;
  email: string;
  role: string;
  organizationId: string;
  status: string;
  expiresAt: Date | string;
};

export type InvitationAcceptanceResult = {
  status: number;
  ok: boolean;
  message: string;
};

function result(status: number, message: string): InvitationAcceptanceResult {
  return { status, ok: status >= 200 && status < 300, message };
}

export async function acceptInvitation(
  request: Request,
  invitationIdFromQuery: string | null,
): Promise<InvitationAcceptanceResult> {
  let invitationId = invitationIdFromQuery;
  if (request.method === "POST") {
    try {
      const form = await request.formData();
      const value = form.get("id");
      if (typeof value === "string" && value.trim()) invitationId = value.trim();
    } catch {
      return result(400, "The invitation form was not valid.");
    }
  }
  if (!invitationId) return result(400, "An invitation ID is required.");

  const auth = createAuth(env as AuthEnv);
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) {
    return result(401, "Sign in to this server first, then open the invitation link again.");
  }
  if (!session.user.emailVerified) {
    return result(403, "Verify your email address before accepting an invitation.");
  }

  const context = await auth.$context;
  const adapter = context.adapter;
  const invitation = await adapter.findOne<InvitationRow>({
    model: "invitation",
    where: [{ field: "id", value: invitationId }],
  });
  const now = Date.now();
  if (
    !invitation ||
    invitation.status !== "pending" ||
    new Date(invitation.expiresAt).getTime() <= now
  ) {
    return result(404, "That invitation was not found or is no longer available.");
  }
  if (invitation.email.toLowerCase() !== String(session.user.email).toLowerCase()) {
    return result(403, "This invitation was sent to a different email address.");
  }

  const existing = await adapter.findOne<{ id: string }>({
    model: "member",
    where: [
      { field: "organizationId", value: invitation.organizationId },
      { field: "userId", value: session.user.id },
    ],
  });
  if (existing) {
    return result(409, "You are already a member of that company.");
  }

  await adapter.create({
    model: "member",
    data: {
      organizationId: invitation.organizationId,
      userId: session.user.id,
      role: invitation.role || "member",
      createdAt: new Date(),
    },
  });
  await adapter.update({
    model: "invitation",
    where: [{ field: "id", value: invitation.id }],
    update: { status: "accepted" },
  });
  return result(200, "Invitation accepted. Reconnect your AI app to choose the company.");
}
