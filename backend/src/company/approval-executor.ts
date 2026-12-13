import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import {
  activateAdCampaignByApproval,
  applyAdSpendChangeByApproval,
  type StagedAdCampaignRecord,
} from "./ads-guard";
import {
  proxyCompanyToolsRequest,
  type AgentaServiceAuth,
} from "./company-agenta-proxies";
import type { GithubReleaseBridge } from "./company-service";
import {
  dbUpsertExecutionReceipt,
  type ExecutionReceiptRecord,
} from "./company-state-db";
import { extractValidConnectedIntegrations } from "./readiness-service";
import { isSyntheticTestId } from "./company-runtime-config";

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

const SOCIAL_INTEGRATION_MAP: Record<string, string> = {
  x: "twitter",
  twitter: "twitter",
  tweet: "twitter",
  linkedin: "linkedin",
  reddit: "reddit",
  instagram: "instagram",
  youtube: "youtube",
  tiktok: "tiktok",
  discord: "discord",
};

const EMAIL_INTEGRATION_MAP: Record<string, string> = {
  gmail: "gmail",
  resend: "resend",
  loops: "loops",
};

const AD_INTEGRATION_MAP: Record<string, string> = {
  meta: "meta_ads",
  facebook: "meta_ads",
  meta_ads: "meta_ads",
  google: "google_ads",
  google_ads: "google_ads",
  tiktok: "tiktok_ads",
  tiktok_ads: "tiktok_ads",
  linkedin: "linkedin_ads",
  linkedin_ads: "linkedin_ads",
  x: "x_ads",
  twitter: "x_ads",
  x_ads: "x_ads",
};

export function resolveApprovalTargetIntegration(
  actionType: string,
  payload: Record<string, unknown>
): { provider: string; integration: string; requiresExternalConnection: boolean } | null {
  const act = actionType.trim().toLowerCase();
  const rawPlatform = String(
    payload.integration || payload.platform || payload.channel || payload.provider || ""
  )
    .trim()
    .toLowerCase();

  if (act === "launch_ad_campaign" || act === "ad_spend_change") {
    const mapped = AD_INTEGRATION_MAP[rawPlatform] || "meta_ads";
    return { provider: "composio", integration: mapped, requiresExternalConnection: true };
  }

  if (act === "publish_post") {
    const mapped = SOCIAL_INTEGRATION_MAP[rawPlatform] || "twitter";
    return { provider: "composio", integration: mapped, requiresExternalConnection: true };
  }

  if (act === "send_campaign" || act === "send_proposal") {
    const mapped = EMAIL_INTEGRATION_MAP[rawPlatform] || "gmail";
    return { provider: "composio", integration: mapped, requiresExternalConnection: true };
  }

  if (act === "publish_release") {
    return { provider: "github", integration: "github", requiresExternalConnection: true };
  }

  return null;
}

async function fetchLiveConnectedIntegrations(
  auth: AgentaServiceAuth | null,
  payloadHint?: unknown
): Promise<{ connected: Set<string>; reachable: boolean; error?: string }> {
  const set = new Set<string>();
  const hasExplicitHint = Array.isArray(payloadHint);
  if (hasExplicitHint) {
    for (const k of payloadHint) {
      if (typeof k === "string" && k.trim()) {
        set.add(k.trim().toLowerCase());
      }
    }
  }
  const isPlaceholderProj = !auth?.projId || isSyntheticTestId(auth.projId);
  if (auth && !isPlaceholderProj) {
    try {
      const res = await proxyCompanyToolsRequest({
        auth,
        subPath: "/connections/query",
        method: "POST",
        body: {},
      });
      if (
        res.status >= 400 ||
        (isPlainRecord(res.data) && res.data.offline === true && !hasExplicitHint)
      ) {
        const detail =
          (isPlainRecord(res.data) &&
            typeof res.data.detail === "string" &&
            res.data.detail) ||
          `Agenta tools service returned HTTP ${res.status}`;
        return { connected: set, reachable: false, error: detail };
      }
      for (const key of extractValidConnectedIntegrations(res.data)) {
        set.add(key);
      }
    } catch (err) {
      if (!hasExplicitHint) {
        return {
          connected: set,
          reachable: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }
  return { connected: set, reachable: true };
}

async function writePostOrOutreachLaunchPack(params: {
  projectPath: string;
  approvalId: string;
  actionType: string;
  integration: string;
  payload: Record<string, unknown>;
}): Promise<string> {
  const { projectPath, approvalId, actionType, integration, payload } = params;
  const safeId = approvalId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 36) || `appr_${Date.now()}`;
  const dept = actionType === "send_campaign" || actionType === "send_proposal" ? "sales" : "growth";
  const relDir = `company/artifacts/${dept}/launch-packs/${safeId}`;
  const absDir = path.join(projectPath, relDir);
  await fs.mkdir(absDir, { recursive: true });

  const jsonRel = `${relDir}/launch-pack.json`;
  const mdRel = `${relDir}/launch-pack.md`;

  const title =
    (typeof payload.title === "string" && payload.title.trim()) ||
    (typeof payload.subject === "string" && payload.subject.trim()) ||
    `${actionType} (${integration})`;
  const copyText =
    (typeof payload.body === "string" && payload.body) ||
    (typeof payload.text === "string" && payload.text) ||
    (typeof payload.content === "string" && payload.content) ||
    (typeof payload.touch_1 === "string" && payload.touch_1) ||
    "";

  const mdLines = [
    `# Approved Draft Launch Pack — ${title}`,
    "",
    `- **Action:** \`${actionType}\``,
    `- **Target Channel:** \`${integration}\` *(not connected — exported as ready-to-send pack)*`,
    `- **Approval ID:** \`${approvalId}\``,
    "",
    "## Approved Copy",
    "",
    copyText || "```json\n" + JSON.stringify(payload, null, 2) + "\n```",
    "",
  ];

  await Promise.all([
    fs.writeFile(path.join(projectPath, jsonRel), JSON.stringify(payload, null, 2), "utf-8"),
    fs.writeFile(path.join(projectPath, mdRel), mdLines.join("\n"), "utf-8"),
  ]);

  return mdRel;
}

function extractExternalReceiptIds(raw: unknown): {
  externalId: string | null;
  externalUrl: string | null;
} {
  if (!isPlainRecord(raw)) return { externalId: null, externalUrl: null };
  const nested = isPlainRecord(raw.data)
    ? raw.data
    : isPlainRecord(raw.result)
    ? raw.result
    : raw;
  const externalId =
    (typeof nested.id === "string" && nested.id) ||
    (typeof nested.message_id === "string" && nested.message_id) ||
    (typeof nested.tweet_id === "string" && nested.tweet_id) ||
    (typeof nested.post_id === "string" && nested.post_id) ||
    (typeof nested.campaign_id === "string" && nested.campaign_id) ||
    (typeof raw.id === "string" && raw.id) ||
    null;
  const externalUrl =
    (typeof nested.url === "string" && nested.url) ||
    (typeof nested.html_url === "string" && nested.html_url) ||
    (typeof nested.permalink === "string" && nested.permalink) ||
    (typeof nested.post_url === "string" && nested.post_url) ||
    (typeof raw.url === "string" && raw.url) ||
    null;
  return { externalId, externalUrl };
}

export interface ApprovalExecutionOutcome {
  receipt: ExecutionReceiptRecord;
  activatedCampaign?: StagedAdCampaignRecord | null;
  publishedRelease?: Record<string, unknown> | null;
  shouldDispatchAgentContinuation: boolean;
}

export async function executeApprovedCompanyAction(params: {
  projectPath: string;
  projectName: string;
  approvalId: string;
  actionType: string;
  payload: Record<string, unknown>;
  auth: AgentaServiceAuth | null;
  githubReleaseBridge?: GithubReleaseBridge;
  connectedIntegrationsHint?: string[];
}): Promise<ApprovalExecutionOutcome> {
  const {
    projectPath,
    projectName,
    approvalId,
    actionType,
    payload,
    auth,
    githubReleaseBridge,
    connectedIntegrationsHint,
  } = params;
  const now = new Date().toISOString();
  const act = actionType.trim().toLowerCase();

  // 1. GitHub Release (`publish_release`)
  if (act === "publish_release") {
    if (githubReleaseBridge) {
      const ghCtx = await githubReleaseBridge.getReleaseContext(projectName).catch(() => null);
      if (!ghCtx?.connected) {
        const clPath = "company/CHANGELOG.md";
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "draft_only",
          status: "approved_ready_to_export",
          provider: "github",
          integration: "github",
          launch_pack_path: clPath,
          summary:
            "Release approved in company/CHANGELOG.md. Connect GitHub in Studio to publish a live GitHub Release.",
          executed_at: now,
        });
        return {
          receipt,
          shouldDispatchAgentContinuation: false,
        };
      }

      const tagName = String(payload.tag_name || payload.tagName || payload.version || "").trim();
      if (!tagName) {
        const errMsg = "Missing required `tag_name` or `version` in publish_release payload.";
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "live",
          status: "execution_failed",
          provider: "github",
          integration: "github",
          summary: errMsg,
          error: errMsg,
          executed_at: now,
        });
        return {
          receipt,
          shouldDispatchAgentContinuation: false,
        };
      }
      const title = String(payload.title || payload.name || tagName).trim();
      let bodyText = typeof payload.body === "string" ? payload.body : "";
      if (!bodyText.trim()) {
        const clAbs = path.join(projectPath, "company", "CHANGELOG.md");
        if (fsSync.existsSync(clAbs)) {
          bodyText = await fs.readFile(clAbs, "utf-8").catch(() => "");
        }
      }
      const targetCommitish =
        typeof payload.target_commitish === "string"
          ? payload.target_commitish
          : typeof payload.commit_sha === "string"
          ? payload.commit_sha
          : undefined;
      try {
        const published = await githubReleaseBridge.createRelease(projectName, {
          tagName,
          name: title || tagName,
          body: bodyText,
          targetCommitish,
          draft: Boolean(payload.draft),
          prerelease: Boolean(payload.prerelease),
        });
        const htmlUrl = typeof published.html_url === "string" ? published.html_url : null;
        const extId = published.id !== undefined ? String(published.id) : tagName;
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "live",
          status: "executed_live",
          provider: "github",
          integration: "github",
          external_id: extId,
          external_url: htmlUrl,
          summary: `Published GitHub Release ${tagName}${htmlUrl ? ` (${htmlUrl})` : ""}.`,
          executed_at: now,
        });
        return {
          receipt,
          publishedRelease: published,
          shouldDispatchAgentContinuation: false,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "live",
          status: "execution_failed",
          provider: "github",
          integration: "github",
          summary: `GitHub Release publish failed: ${msg}`,
          error: msg,
          executed_at: now,
        });
        return {
          receipt,
          shouldDispatchAgentContinuation: false,
        };
      }
    }
  }

  // 2. External Channel Actions (`launch_ad_campaign`, `publish_post`, `send_campaign`, `send_proposal`)
  const target = resolveApprovalTargetIntegration(act, payload);
  if (target) {
    const connCheck = await fetchLiveConnectedIntegrations(
      auth,
      connectedIntegrationsHint ?? payload.connected_integrations
    );
    if (!connCheck.reachable) {
      const errMsg = `Cannot verify ${target.integration} connection status: ${connCheck.error || "Agenta tools service is offline"}.`;
      const receipt = dbUpsertExecutionReceipt(projectPath, {
        approval_id: approvalId,
        action_type: act,
        mode: "live",
        status: "execution_failed",
        provider: target.provider,
        integration: target.integration,
        summary: errMsg,
        error: errMsg,
        executed_at: now,
      });
      return {
        receipt,
        shouldDispatchAgentContinuation: false,
      };
    }
    const isConnected = connCheck.connected.has(target.integration);

    // 2a. Paid Ad Campaign Launch
    if (act === "launch_ad_campaign") {
      if (!isConnected) {
        const exported = await activateAdCampaignByApproval(projectPath, approvalId, {
          providerConnected: false,
        });
        const packPath =
          exported?.launch_pack_path ||
          (await writePostOrOutreachLaunchPack({
            projectPath,
            approvalId,
            actionType: act,
            integration: target.integration,
            payload,
          }));
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "draft_only",
          status: "approved_ready_to_export",
          provider: target.provider,
          integration: target.integration,
          launch_pack_path: packPath,
          summary: `Approved in Draft Mode (no ${target.integration} account connected). Exported ready-to-upload Launch Pack with UTMs and ad copy.`,
          executed_at: now,
        });
        return {
          receipt,
          activatedCampaign: exported,
          shouldDispatchAgentContinuation: false,
        };
      }

      // Connected ad account: if deterministic Composio action supplied, call it; else activate live & dispatch
      const composioAction =
        typeof payload.composio_action === "string" && payload.composio_action.trim()
          ? payload.composio_action.trim()
          : null;
      let externalId: string | null =
        typeof payload.external_campaign_id === "string" ? payload.external_campaign_id : null;
      let externalUrl: string | null =
        typeof payload.external_url === "string" ? payload.external_url : null;

      if (composioAction && auth) {
        const callRes = await proxyCompanyToolsRequest({
          auth,
          subPath: "/call",
          method: "POST",
          body: {
            provider: target.provider,
            integration: target.integration,
            action: composioAction,
            arguments: isPlainRecord(payload.arguments) ? payload.arguments : payload,
          },
        });
        const isCallError =
          callRes.status >= 400 ||
          (isPlainRecord(callRes.data) && callRes.data.ok === false);
        if (isCallError) {
          const errMsg =
            (isPlainRecord(callRes.data) &&
              typeof callRes.data.message === "string" &&
              callRes.data.message) ||
            (isPlainRecord(callRes.data) &&
              typeof callRes.data.detail === "string" &&
              callRes.data.detail) ||
            `HTTP ${callRes.status}`;
          const receipt = dbUpsertExecutionReceipt(projectPath, {
            approval_id: approvalId,
            action_type: act,
            mode: "live",
            status: "execution_failed",
            provider: target.provider,
            integration: target.integration,
            summary: `Failed to launch campaign on ${target.integration}: ${errMsg}`,
            error: errMsg,
            executed_at: now,
          });
          return {
            receipt,
            shouldDispatchAgentContinuation: false,
          };
        }
        const extracted = extractExternalReceiptIds(callRes.data);
        externalId = extracted.externalId || externalId;
        externalUrl = extracted.externalUrl || externalUrl;
      }

      const activated = await activateAdCampaignByApproval(projectPath, approvalId, {
        providerConnected: true,
        externalCampaignId: externalId,
        externalUrl,
      });
      const receipt = dbUpsertExecutionReceipt(projectPath, {
        approval_id: approvalId,
        action_type: act,
        mode: "live",
        status: composioAction ? "executed_live" : "dispatched_connected",
        provider: target.provider,
        integration: target.integration,
        external_id: activated?.external_campaign_id ?? externalId ?? null,
        external_url: externalUrl,
        summary: `Connected ${target.integration} account verified; campaign marked LIVE_ON_PLATFORM.`,
        executed_at: now,
      });
      return {
        receipt,
        activatedCampaign: activated,
        shouldDispatchAgentContinuation: !composioAction,
      };
    }

    // 2a-bis. Paid Ad Campaign Spend / Budget Change (`ad_spend_change`)
    if (act === "ad_spend_change") {
      if (!isConnected) {
        const updatedCampaign = await applyAdSpendChangeByApproval(projectPath, payload, {
          providerConnected: false,
        });
        if (!updatedCampaign) {
          const errMsg = "Target ad campaign not found or invalid daily_budget_usd for ad_spend_change.";
          const receipt = dbUpsertExecutionReceipt(projectPath, {
            approval_id: approvalId,
            action_type: act,
            mode: "draft_only",
            status: "execution_failed",
            provider: target.provider,
            integration: target.integration,
            summary: errMsg,
            error: errMsg,
            executed_at: now,
          });
          return {
            receipt,
            shouldDispatchAgentContinuation: false,
          };
        }
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "draft_only",
          status: "approved_ready_to_export",
          provider: target.provider,
          integration: target.integration,
          launch_pack_path: updatedCampaign.launch_pack_path ?? null,
          summary: `Updated daily budget on "${updatedCampaign.name}" to $${updatedCampaign.daily_budget_usd.toFixed(2)}/day and refreshed Launch Pack.`,
          executed_at: now,
        });
        return {
          receipt,
          activatedCampaign: updatedCampaign,
          shouldDispatchAgentContinuation: false,
        };
      }

      const composioAction =
        typeof payload.composio_action === "string" && payload.composio_action.trim()
          ? payload.composio_action.trim()
          : null;
      let externalId: string | null =
        typeof payload.external_campaign_id === "string" ? payload.external_campaign_id : null;
      let externalUrl: string | null =
        typeof payload.external_url === "string" ? payload.external_url : null;

      if (composioAction && auth) {
        const callRes = await proxyCompanyToolsRequest({
          auth,
          subPath: "/call",
          method: "POST",
          body: {
            provider: target.provider,
            integration: target.integration,
            action: composioAction,
            arguments: isPlainRecord(payload.arguments) ? payload.arguments : payload,
          },
        });
        const isCallError =
          callRes.status >= 400 ||
          (isPlainRecord(callRes.data) && callRes.data.ok === false);
        if (isCallError) {
          const errMsg =
            (isPlainRecord(callRes.data) &&
              typeof callRes.data.message === "string" &&
              callRes.data.message) ||
            (isPlainRecord(callRes.data) &&
              typeof callRes.data.detail === "string" &&
              callRes.data.detail) ||
            `HTTP ${callRes.status}`;
          const receipt = dbUpsertExecutionReceipt(projectPath, {
            approval_id: approvalId,
            action_type: act,
            mode: "live",
            status: "execution_failed",
            provider: target.provider,
            integration: target.integration,
            summary: `Failed to update ad budget on ${target.integration}: ${errMsg}`,
            error: errMsg,
            executed_at: now,
          });
          return {
            receipt,
            shouldDispatchAgentContinuation: false,
          };
        }
        const extracted = extractExternalReceiptIds(callRes.data);
        externalId = extracted.externalId || externalId;
        externalUrl = extracted.externalUrl || externalUrl;
      }

      const updatedCampaign = await applyAdSpendChangeByApproval(projectPath, payload, {
        providerConnected: true,
        externalCampaignId: externalId,
        externalUrl,
      });
      const receipt = dbUpsertExecutionReceipt(projectPath, {
        approval_id: approvalId,
        action_type: act,
        mode: "live",
        status: composioAction ? "executed_live" : "dispatched_connected",
        provider: target.provider,
        integration: target.integration,
        external_id: updatedCampaign?.external_campaign_id ?? externalId ?? null,
        external_url: externalUrl,
        summary: updatedCampaign
          ? `Updated daily budget on "${updatedCampaign.name}" to $${updatedCampaign.daily_budget_usd.toFixed(2)}/day on ${target.integration}.`
          : `Approved ad spend change on ${target.integration}.`,
        executed_at: now,
      });
      return {
        receipt,
        activatedCampaign: updatedCampaign,
        shouldDispatchAgentContinuation: !composioAction,
      };
    }

    // 2b. Social Publishing & Email Outreach (`publish_post`, `send_campaign`, `send_proposal`)
    if (!isConnected) {
      const packPath = await writePostOrOutreachLaunchPack({
        projectPath,
        approvalId,
        actionType: act,
        integration: target.integration,
        payload,
      });
      const receipt = dbUpsertExecutionReceipt(projectPath, {
        approval_id: approvalId,
        action_type: act,
        mode: "draft_only",
        status: "approved_ready_to_export",
        provider: target.provider,
        integration: target.integration,
        launch_pack_path: packPath,
        summary: `Approved as Ready-to-Export Draft (${target.integration} is not connected yet — skipped wasted LLM turn). Connect ${target.integration} to publish directly or download Launch Pack.`,
        executed_at: now,
      });
      return {
        receipt,
        shouldDispatchAgentContinuation: false,
      };
    }

    // Connected social/email account: run deterministic Composio tool call if structured action/fields exist
    const composioAction =
      typeof payload.composio_action === "string" && payload.composio_action.trim()
        ? payload.composio_action.trim()
        : null;
    if (composioAction && auth) {
      const callRes = await proxyCompanyToolsRequest({
        auth,
        subPath: "/call",
        method: "POST",
        body: {
          provider: target.provider,
          integration: target.integration,
          action: composioAction,
          arguments: isPlainRecord(payload.arguments) ? payload.arguments : payload,
        },
      });
      const isCallError =
        callRes.status >= 400 ||
        (isPlainRecord(callRes.data) && callRes.data.ok === false);
      if (isCallError) {
        const errMsg =
          (isPlainRecord(callRes.data) &&
            typeof callRes.data.message === "string" &&
            callRes.data.message) ||
          `HTTP ${callRes.status}`;
        const receipt = dbUpsertExecutionReceipt(projectPath, {
          approval_id: approvalId,
          action_type: act,
          mode: "live",
          status: "execution_failed",
          provider: target.provider,
          integration: target.integration,
          summary: `Provider call failed on ${target.integration}: ${errMsg}`,
          error: errMsg,
          executed_at: now,
        });
        return {
          receipt,
          shouldDispatchAgentContinuation: false,
        };
      }
      const { externalId, externalUrl } = extractExternalReceiptIds(callRes.data);
      const receipt = dbUpsertExecutionReceipt(projectPath, {
        approval_id: approvalId,
        action_type: act,
        mode: "live",
        status: "executed_live",
        provider: target.provider,
        integration: target.integration,
        external_id: externalId ?? null,
        external_url: externalUrl,
        summary: `Executed ${act} via connected ${target.integration} integration.`,
        executed_at: now,
      });
      return {
        receipt,
        shouldDispatchAgentContinuation: false,
      };
    }

    // Connected integration present without pre-bound Composio action name -> dispatch connected specialist turn
    const receipt = dbUpsertExecutionReceipt(projectPath, {
      approval_id: approvalId,
      action_type: act,
      mode: "live",
      status: "dispatched_connected",
      provider: target.provider,
      integration: target.integration,
      summary: `Active ${target.integration} connection verified; dispatched specialist turn to complete live delivery.`,
      executed_at: now,
    });
    return {
      receipt,
      shouldDispatchAgentContinuation: true,
    };
  }

  // 3. Internal / Governance Approvals (`approve_spec`, `deploy_prod`, `refund`, etc.)
  const receipt = dbUpsertExecutionReceipt(projectPath, {
    approval_id: approvalId,
    action_type: act,
    mode: "live",
    status: "dispatched_connected",
    summary: `Founder approved ${act}; continuation dispatched.`,
    executed_at: now,
  });
  return {
    receipt,
    shouldDispatchAgentContinuation: true,
  };
}
