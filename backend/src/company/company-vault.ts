import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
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

export function getDeniedVaultWritePrefixes(actorAgentId?: string | null): {
  deniedDirs: string[];
  deniedFiles: string[];
} {
  const actor = (actorAgentId || "founder").trim().toLowerCase() || "founder";
  if (actor === "founder" || actor === "human" || actor === "admin") {
    return { deniedDirs: [], deniedFiles: [] };
  }
  const deniedDirs: string[] = [];
  const deniedFiles: string[] = [];
  for (const rule of VAULT_ACL_RULES) {
    if (!rule.allowedWriters.includes(actor)) {
      if (rule.prefix.endsWith("/")) {
        deniedDirs.push(rule.prefix.replace(/\/+$/, ""));
      } else {
        deniedFiles.push(rule.prefix);
      }
    }
  }
  return { deniedDirs, deniedFiles };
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
      : productTruth?.monetization_model
      ? `- **Model**: ${productTruth.monetization_model} (tier prices not yet hardcoded in source — Founder approval required before publishing).`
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

  const extraCharterLines: string[] = [];
  if (productTruth?.north_star_goal) {
    extraCharterLines.push(`- **30-Day North Star**: ${productTruth.north_star_goal}`);
  }
  if (productTruth?.core_wedge) {
    extraCharterLines.push(`- **Core Wedge**: ${productTruth.core_wedge}`);
  }
  if (productTruth?.growth_guardrails && productTruth.growth_guardrails.length > 0) {
    extraCharterLines.push(
      `- **Founder Boundaries**: ${productTruth.growth_guardrails.join(" · ")}`
    );
  }

  const vaultVars: Record<string, string> = {
    companyName,
    visionQuote:
      description || productTruth?.tagline || `Autonomous company charter for ${companyName}`,
    stage: productTruth?.stage || "idea_only",
    founderInitialPrompt: productTruth?.founder_initial_prompt || "(Pending founder prompt)",
    northStarLines: extraCharterLines.join("\n"),
    targetBuyer:
      productTruth?.target_buyer || "UNVERIFIED — confirm target audience/buyer with founder",
    corePain:
      productTruth?.core_pain ||
      productTruth?.core_wedge ||
      "UNVERIFIED — confirm core user problem with founder or cited research",
    primaryColor: brand?.primary_color || "UNVERIFIED",
    backgroundColor: brand?.background_color || "UNVERIFIED",
    accentColor: brand?.accent_color || "UNVERIFIED",
    fontSans: brand?.font_sans || "UNVERIFIED",
    fontMono: brand?.font_mono || "UNVERIFIED",
    logoPath: brand?.logo_mount_path || "None detected",
    brandVoice:
      productTruth?.brand_voice ||
      "UNVERIFIED — ask founder for preferred public voice before external publishing",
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

const SEED_MANIFEST_REL_PATH = path.join(".80degrees", ".seed-manifest.json");


async function readSeedManifest(projectPath: string): Promise<Record<string, string>> {
  const manifestPath = path.join(projectPath, SEED_MANIFEST_REL_PATH);
  if (!fsSync.existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(await fs.readFile(manifestPath, "utf-8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {}
  return {};
}

async function saveSeedManifest(
  projectPath: string,
  manifest: Record<string, string>
): Promise<void> {
  const manifestPath = path.join(projectPath, SEED_MANIFEST_REL_PATH);
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
}

/**
 * Writes a seed file if absent, OR refreshes it in-place when its on-disk SHA-256 still matches
 * the previous system-seeded hash (meaning neither Founder nor an Agent has customized it).
 */
export async function writeOrRefreshSystemSeedFile(params: {
  projectPath: string;
  manifestKey: string;
  absTargetPath: string;
  nextContent: string;
  manifest?: Record<string, string>;
}): Promise<{ written: boolean; manifest: Record<string, string> }> {
  const manifest = params.manifest ?? (await readSeedManifest(params.projectPath));
  const nextHash = crypto.createHash("sha256").update(params.nextContent, "utf-8").digest("hex");

  if (!fsSync.existsSync(params.absTargetPath)) {
    await fs.mkdir(path.dirname(params.absTargetPath), { recursive: true });
    await fs.writeFile(params.absTargetPath, params.nextContent, "utf-8");
    manifest[params.manifestKey] = nextHash;
    if (!params.manifest) await saveSeedManifest(params.projectPath, manifest);
    return { written: true, manifest };
  }

  const prevSeedHash = manifest[params.manifestKey];
  if (!prevSeedHash) {
    return { written: false, manifest };
  }

  try {
    const currentOnDisk = await fs.readFile(params.absTargetPath, "utf-8");
    const currentHash = crypto.createHash("sha256").update(currentOnDisk, "utf-8").digest("hex");
    if (currentHash === prevSeedHash && currentHash !== nextHash) {
      await fs.writeFile(params.absTargetPath, params.nextContent, "utf-8");
      manifest[params.manifestKey] = nextHash;
      if (!params.manifest) await saveSeedManifest(params.projectPath, manifest);
      return { written: true, manifest };
    }
  } catch {}

  return { written: false, manifest };
}

export async function ensureLocalCompanyVaultSeeded(params: {
  projectPath: string;
  companyName: string;
  description?: string;
  productTruth?: ProductTruth | null;
}): Promise<VaultSeedFile[]> {
  const files = buildCompanyVaultSeedFiles(params);
  const vaultRoot = path.join(params.projectPath, ".80degrees", "vault");
  const manifest = await readSeedManifest(params.projectPath);
  let mutated = false;
  for (const file of files) {
    const abs = path.join(vaultRoot, file.path);
    const res = await writeOrRefreshSystemSeedFile({
      projectPath: params.projectPath,
      manifestKey: `.80degrees/vault/${file.path}`,
      absTargetPath: abs,
      nextContent: file.content,
      manifest,
    });
    if (res.written) mutated = true;
  }
  if (mutated) {
    await saveSeedManifest(params.projectPath, manifest);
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
