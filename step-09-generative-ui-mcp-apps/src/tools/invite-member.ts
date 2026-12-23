import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { AdminRequiredError, type Tenant } from "../tenant/tenant";
import { CompanyActionError, inviteMember } from "../company/invitations";
import { serviceFailure, toolError } from "./errors";

const InviteMemberInput = z.object({
  email: z
    .string()
    .trim()
    .email("Provide a valid email address.")
    .max(254, "email must be 254 characters or fewer.")
    .describe("Email address of the person to invite as a member of this company."),
});

const InviteMemberOutput = z.object({
  invitation: z.object({
    id: z.string().describe("The invitation ID."),
    email: z.string().describe("The invited email address."),
    role: z.literal("member").describe("The role the invitation grants: member."),
    status: z.literal("pending").describe("The invitation's status."),
    expiresAt: z.string().describe("When the invitation expires (ISO 8601)."),
    acceptUrl: z.string().describe("Link the admin shares out of band; the server sends no email."),
  }),
});

export function registerInviteMember(server: McpServer, tenant: Tenant): void {
  server.registerTool(
    "invite_member",
    {
      title: "Invite company member",
      description:
        "Invite a person to the current company as a member. Only a company admin can use it; members get a 403 error. " +
        "The server sends no email: it returns an invitation link the admin shares out of band. " +
        "The invited person accepts it while signed in with that verified email address.",
      inputSchema: InviteMemberInput,
      outputSchema: InviteMemberOutput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: invite_member is for company admins only. Tell the user that only an admin can invite members.",
        );
      }
      try {
        const invitation = await inviteMember(tenant, email);
        const origin = env.BETTER_AUTH_URL;
        const acceptUrl = `${origin}/accept-invitation?id=${encodeURIComponent(invitation.id)}`;
        return {
          content: [
            {
              type: "text",
              text:
                `Invited ${invitation.email} as a member. No email was sent; share this link with them: ${acceptUrl}`,
            },
          ],
          structuredContent: { invitation: { ...invitation, acceptUrl } },
        };
      } catch (err) {
        if (err instanceof AdminRequiredError) {
          return toolError(
            "403 Forbidden: your role in this company no longer allows inviting members. Tell the user that only an admin can do this.",
          );
        }
        if (err instanceof CompanyActionError) {
          return toolError(err.message);
        }
        return serviceFailure("invite_member", err, "Try again in a moment.", tenant.orgId);
      }
    },
  );
}
