import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import type { ProductTruth } from "./product-truth";
import { renderPromptTemplate } from "../prompts/loader";

export interface VaultSeedFile {
  path: string;
  content: string;
}

export interface VaultAclCheckResult {
  allowed: boolean;
  path: string;
  actor: string;
  reason?: string;
}

const VAULT_ACL_RULES: Array<{
  prefix: string;
  allowedWriters: readonly string[];
  description: string;
}> = [
  {
    prefix: "00-charter/policies.md",
    allowedWriters: ["founder"],
    description: "Founder write-only governance policies",
  },
  {
    prefix: "00-charter/secrets.env",
    allowedWriters: ["founder"],
    description: "Founder write-only vault API secrets",
  },
  {
    prefix: "00-charter/vision.md",
    allowedWriters: ["founder"],
    description: "Founder / Red-Gate company charter vision",
  },
  {
    prefix: "01-product/pricing.md",
    allowedWriters: ["founder"],
    description: "Founder write-only pricing authority",
  },
  {
    prefix: "01-product/icp.md",
    allowedWriters: ["founder", "product"],
    description: "Product Lead ICP specification",
  },
  {
    prefix: "01-product/brand.md",
    allowedWriters: ["founder", "product"],
    description: "Product Lead brand tokens & voice",
  },
  {
    prefix: "02-specs/",
    allowedWriters: ["founder", "product"],
    description: "Product Lead approved PRDs",
  },
  {
    prefix: "03-architecture/",
    allowedWriters: ["founder", "qa", "engineering"],
    description: "QA & Engineering architecture/security invariants",
  },
  {
    prefix: "05-legal/",
    allowedWriters: ["founder", "finance"],
    description: "Finance & Legal Ops compliance documents",
  },
];

export function normalizeVaultPath(rawPath: string): string {
  const slashed = String(rawPath || "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\/+/, "")
    .replace(/^agent-files\/+/i, "");
  if (!slashed) return "";
  const normalized = path.posix.normalize(slashed).replace(/^\/+/, "");
  const cleaned = normalized.replace(/^(?:\.\.?\/)+/, "").replace(/^agent-files\/+/i, "");
  return cleaned === "." ? "" : cleaned;
}

/**
 * Enforces canonical `company-vault/` path write-ACLs.
 * - `00-charter/POLICIES.md`, `00-charter/VISION.md`, `01-product/PRICING.md`: Founder write-only.
 * - `01-product/{ICP,BRAND}.md`, `02-specs/*`: `product` (+ Founder).
 * - `03-architecture/*`: `qa` / `engineering` (+ Founder).
 * - `05-legal/*`: `finance` (+ Founder).
 */
export function checkVaultWritePermission(
  rawFilePath: string,
  actorAgentId?: string | null
): VaultAclCheckResult {
  const cleanPath = normalizeVaultPath(rawFilePath);
  const lowerPath = cleanPath.toLowerCase();
  const actor = (actorAgentId || "founder").trim().toLowerCase() || "founder";

  if (actor === "founder" || actor === "human" || actor === "admin") {
    return { allowed: true, path: cleanPath, actor };
  }

  for (const rule of VAULT_ACL_RULES) {
    const matches = rule.prefix.endsWith("/")
      ? lowerPath.startsWith(rule.prefix)
      : lowerPath === rule.prefix;
    if (matches) {
      if (rule.allowedWriters.includes(actor)) {
        return { allowed: true, path: cleanPath, actor };
      }
      return {
        allowed: false,
        path: cleanPath,
        actor,
        reason: `Write denied for agent "${actor}" on "${cleanPath}" (${rule.description}; allowed: ${rule.allowedWriters.join(", ")}).`,
      };
    }
  }

  return { allowed: true, path: cleanPath, actor };
}

export function buildCompanyVaultSeedFiles(params: {
  companyName: string;
  description?: string;
  productTruth?: ProductTruth | null;
}): VaultSeedFile[] {
  const { companyName, description, productTruth } = params;
  const brand = productTruth?.brand_tokens;
  const pricingLines =
    productTruth?.pricing_tiers && productTruth.pricing_tiers.length > 0
      ? productTruth.pricing_tiers
          .map((t) => `- **${t.name}**: ${t.price} (\`${t.source_file}\`)`)
          .join("\n")
      : "- Pricing tiers not yet finalized in code (Founder approval required before publishing).";

  const sdks = productTruth?.installed_sdks;
  const subprocessorRows: string[] = [];
  if (sdks?.payments) subprocessorRows.push(`- **Payments**: ${sdks.payments}`);
  if (sdks?.analytics) subprocessorRows.push(`- **Analytics**: ${sdks.analytics}`);
  if (sdks?.error_monitoring) subprocessorRows.push(`- **Error Monitoring**: ${sdks.error_monitoring}`);
  if (sdks?.ad_pixels && sdks.ad_pixels.length > 0) {
    subprocessorRows.push(`- **Advertising Pixels**: ${sdks.ad_pixels.join(", ")}`);
  }

  const subprocessorLines =
    subprocessorRows.length > 0
      ? subprocessorRows.join("\n")
      : "- None detected yet; re-audit when analytics, billing, or monitoring SDKs are added.";

  const vaultVars: Record<string, string> = {
    companyName,
    visionQuote:
      description || productTruth?.tagline || `Autonomous company charter for ${companyName}`,
    stage: productTruth?.stage || "idea_only",
    founderInitialPrompt: productTruth?.founder_initial_prompt || "(Pending founder prompt)",
    targetBuyer:
      productTruth?.target_buyer || "UNVERIFIED — confirm target audience/buyer with founder",
    corePain:
      productTruth?.core_pain || "UNVERIFIED — confirm core user problem with founder or cited research",
    primaryColor: brand?.primary_color || "UNVERIFIED",
    backgroundColor: brand?.background_color || "UNVERIFIED",
    accentColor: brand?.accent_color || "UNVERIFIED",
    fontSans: brand?.font_sans || "UNVERIFIED",
    fontMono: brand?.font_mono || "UNVERIFIED",
    logoPath: brand?.logo_mount_path || "None detected",
    pricingLines,
    subprocessorLines,
  };

  const vaultSeedPaths = [
    "00-charter/VISION.md",
    "00-charter/POLICIES.md",
    "01-product/ICP.md",
    "01-product/BRAND.md",
    "01-product/PRICING.md",
    "02-specs/README.md",
    "03-architecture/INVARIANTS.md",
    "04-playbooks/OPERATIONS.md",
    "05-legal/PRIVACY_AND_SUBPROCESSORS.md",
  ] as const;

  return vaultSeedPaths.map((relPath) => ({
    path: relPath,
    content: `${renderPromptTemplate(`seeds/vault/${relPath}`, vaultVars)}\n`,
  }));
}

export async function ensureLocalCompanyVaultSeeded(params: {
  projectPath: string;
  companyName: string;
  description?: string;
  productTruth?: ProductTruth | null;
}): Promise<VaultSeedFile[]> {
  const files = buildCompanyVaultSeedFiles(params);
  const vaultRoot = path.join(params.projectPath, ".80degrees", "vault");
  for (const file of files) {
    const abs = path.join(vaultRoot, file.path);
    if (!fsSync.existsSync(abs)) {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, file.content, "utf-8");
    }
  }
  return files;
}

export async function readLocalVaultFile(
  projectPath: string,
  relVaultPath: string
): Promise<string | null> {
  const clean = normalizeVaultPath(relVaultPath);
  const vaultRoot = path.resolve(projectPath, ".80degrees", "vault");
  const target = path.resolve(vaultRoot, clean);
  if (!target.startsWith(vaultRoot + path.sep)) return null;
  if (!fsSync.existsSync(target)) return null;
  try {
    return await fs.readFile(target, "utf-8");
  } catch {
    return null;
  }
}
