import type { McpServer } from "@modelcontextprotocol/server";
import {
  SkillsExtension,
  skillEntry,
  type Skill,
  type SkillReadResult,
  type SkillSource,
} from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReviewSkill from "./monthly-sales-review/SKILL.md";
import type { Tenant } from "../tenant/tenant";
import type { TenantDatabase } from "../tenant/router";
import {
  getCompanyPlaybook,
  renderCompanyPlaybookSkill,
} from "../company/playbook";

export const MONTHLY_SALES_REVIEW_URI = "skill://monthly-sales-review/SKILL.md";
export const COMPANY_PLAYBOOK_URI = "skill://company-playbook/SKILL.md";

const SKILL_MIME_TYPE = "text/markdown";

type SkillFile = { uri: string; text: string };

type LoadedSkills = {
  entries: Skill[];
  files: Map<string, SkillFile>;
};

let sharedSkillEntry: Promise<Skill> | undefined;

function getSharedSkillEntry(): Promise<Skill> {
  // Built once per isolate from the bundled, tenant-free skill file.
  sharedSkillEntry ??= skillEntry("monthly-sales-review", {
    "SKILL.md": monthlySalesReviewSkill,
  });
  return sharedSkillEntry;
}

function canonicalUri(uri: string): string | undefined {
  try {
    return new URL(uri).href;
  } catch {
    return undefined;
  }
}

// Builds the skills this caller may see from the latest stored playbook, so a
// saved playbook change produces a new digest on the next list, get or read.
async function loadSkills(tenant: Tenant, db: TenantDatabase): Promise<LoadedSkills> {
  const [shared, playbook] = await Promise.all([
    getSharedSkillEntry(),
    getCompanyPlaybook(db, tenant),
  ]);
  const companyPlaybookText = renderCompanyPlaybookSkill(playbook);
  const companyPlaybook = await skillEntry("company-playbook", {
    "SKILL.md": companyPlaybookText,
  });
  return {
    entries: [shared, companyPlaybook].sort((a, b) =>
      a.uri < b.uri ? -1 : a.uri > b.uri ? 1 : 0,
    ),
    files: new Map<string, SkillFile>([
      [canonicalUri(shared.uri) ?? shared.uri, { uri: shared.uri, text: monthlySalesReviewSkill }],
      [
        canonicalUri(companyPlaybook.uri) ?? companyPlaybook.uri,
        { uri: companyPlaybook.uri, text: companyPlaybookText },
      ],
    ]),
  };
}

function createSkillSource(tenant: Tenant, db: TenantDatabase): SkillSource {
  return {
    async list() {
      const { entries } = await loadSkills(tenant, db);
      return { skills: entries };
    },
    async get(uri) {
      const wanted = canonicalUri(uri);
      if (wanted === undefined) return undefined;
      const { entries } = await loadSkills(tenant, db);
      return entries.find((entry) => canonicalUri(entry.uri) === wanted);
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      const wanted = canonicalUri(uri);
      if (wanted === undefined) return undefined;
      const { files } = await loadSkills(tenant, db);
      const file = files.get(wanted);
      if (!file) return undefined;
      return { text: file.text, mimeType: SKILL_MIME_TYPE };
    },
    async listResources() {
      const { entries } = await loadSkills(tenant, db);
      return entries.map((entry) => ({
        uri: entry.uri,
        name: entry.frontmatter.name,
        description: entry.frontmatter.description,
        mimeType: SKILL_MIME_TYPE,
      }));
    },
  };
}

// Attaches the MCP Skills extension to one request's server. The source is
// built for this request's verified tenant, so skills/list and skills/get only
// ever consider the shared skill and that company's own playbook. Cache hints
// are explicitly private with zero TTL because both the list and the playbook
// content depend on the caller.
export function registerSkills(
  server: McpServer,
  tenant: Tenant,
  db: TenantDatabase,
): void {
  const skills = new SkillsExtension({
    source: createSkillSource(tenant, db),
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  });
  skills.attach(server);
}
