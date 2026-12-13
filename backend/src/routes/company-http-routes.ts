import {
  resolveProjectAgentRole,
  verifyRemoteWorkspaceActor,
} from "../company/workspace-identity-auth";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  prepareStudioParityGatewayRequestWithMeta,
  resolveDynamicRegistryModel,
} from "../../../gateway/src/tenant-manager";
import {
  evaluateAdKillSwitch,
  listAdCampaigns,
  runPreAdPreflightCheck,
  type AdCampaignPayload,
  type AdVariantMetricsInput,
} from "../company/ads-guard";
import {
  broadcastAgentChanged,
  handleAgentaCompanyRoute,
} from "../company/agenta-company-routes";
import {
  EVENT_SUBSCRIBERS_BY_TOPIC,
  listCompanyEvents,
  type CompanyEventTopic,
} from "../company/company-events";
import { companyService } from "../company/company-service";
import {
  estimateGeminiStudioCostUsd,
  type GeminiMediaAction,
  type GeminiReferenceImageInput,
} from "../company/gemini-media-studio";
import {
  applyWakeupSyncAction,
  inspectWakeupSyncState,
  renewWorkspaceActiveLease,
  type WakeupSyncAction,
} from "../company/git-sync-service";
import {
  estimateLlmCostUsd,
  evaluatePolicyGate,
  extractLlmUsageFromPayload,
  getDailySpendSummary,
  isFreeLocalLlmModel,
  isUserApiKeyBackedProvider,
  loadProjectPolicyConfig,
  type SpendCategory,
} from "../company/governance-service";
import {
  discoverLeads,
  enrichLead,
  listLeads,
  suppressLead,
  syncLeadsToCrm,
  upsertLeads,
  type LeadUpsertInput,
} from "../company/leads-service";
import {
  assertNoSymlinkChain,
  isProtectedWorkspaceRelPath,
  LocalWorkspaceExecutor,
  normalizeWorkspaceRelPath,
  type WorkspaceToolName,
} from "../company/local-workspace-executor";
import { logCompany } from "../company/logger";
import {
  getMediaMimeType,
  handleMediaProxyRequest,
  isBinaryMediaPath,
  parseByteRangeHeader,
  type BrandedCardSpec,
  type CarouselDeckSpec,
  type DemoActionStep,
  type DemoCaptionEntry,
  type StoryVideoSpec,
} from "../company/media-engine";
import { probePreviewEndpoints } from "../company/preview-port-probe";
import { buildProjectContextBundle } from "../company/project-context";
import { authorizeCompanyHttpToolCall } from "../company/company-tools-dispatcher";
import {
  runCompanyResearch,
  type ResearchSource,
} from "../company/research-service";
import type { BackendRouteContext } from "./types";

export async function handleCompanyHttpRoutes(params: {
  req: Request;
  url: URL;
  ctx: BackendRouteContext;
}): Promise<Response | null> {
  const { req, url, ctx } = params;
  const {
    corsHeaders: CORS_HEADERS,
    projectManager,
    modelsService,
    activeSockets,
    verifyInternalLlmProxyAuth,
    getOAuthLlmGatewayRouter,
    extractAgentaSessionHint,
  } = ctx;

  if (url.pathname === "/api/companies" && req.method === "GET") {
    try {
      const sessionHint = extractAgentaSessionHint(req);
      const companies = await projectManager.listCompanies(sessionHint);
      return Response.json(companies, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/status\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const status = await companyService.inspectCompanyUnlockStatus(
        project.path,
        project.name,
        project
      );
      return Response.json(status, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/nudge-dismiss\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      await projectManager.updateMeta(projectName, { company_nudge_dismissed: true });
      return Response.json({ success: true, nudgeDismissed: true }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "GET") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const sessionHint = extractAgentaSessionHint(req);
    logCompany("HTTP", `GET /api/projects/${projectName}/company`, sessionHint);
    try {
      const company = await projectManager.getCompany(projectName, sessionHint);
      logCompany("HTTP", `GET /api/projects/${projectName}/company returned:`, company);
      return Response.json({ exists: Boolean(company), company }, { headers: CORS_HEADERS });
    } catch (err) {
      logCompany("HTTP", `GET /api/projects/${projectName}/company error:`, err);
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "POST") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const sessionHint = extractAgentaSessionHint(req);
    try {
      const body = (await req.json().catch(() => ({}))) as {
        name?: string;
        tagline?: string;
        founderGoal?: string;
        liveUrl?: string;
        templateAgents?: string[];
        onboardingProfile?: {
          northStar?: string;
          audience?: string;
          audienceDetail?: string;
          wedges?: string[];
          voice?: string;
          monetization?: string;
          stage?: string;
          guardrails?: string[];
          priorities?: string[];
          instructions?: string;
        };
      };
      const project = await projectManager.getProject(projectName);
      const unlockStatus = await companyService.inspectCompanyUnlockStatus(
        project.path,
        project.name,
        project
      );
      if (!unlockStatus.exists && !unlockStatus.hasProjectContent) {
        return Response.json(
          {
            detail:
              "Build or import your project first before building your company workspace.",
            code: "empty_project_scaffold",
          },
          { status: 409, headers: CORS_HEADERS }
        );
      }
      logCompany("HTTP", `POST /api/projects/${projectName}/company payload:`, {
        body,
        sessionHint,
      });
      const company = await projectManager.saveCompany(projectName, body, sessionHint);
      logCompany("HTTP", `POST /api/projects/${projectName}/company result:`, company);
      return Response.json({ success: true, company }, { headers: CORS_HEADERS });
    } catch (err) {
      logCompany("HTTP", `POST /api/projects/${projectName}/company error:`, err);
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company$/) && req.method === "DELETE") {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    logCompany("HTTP", `DELETE /api/projects/${projectName}/company`);
    try {
      await projectManager.deleteCompany(projectName);
      logCompany("HTTP", `DELETE /api/projects/${projectName}/company success`);
      return Response.json({ success: true }, { headers: CORS_HEADERS });
    } catch (err) {
      logCompany("HTTP", `DELETE /api/projects/${projectName}/company error:`, err);
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/product-truth\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const bundle = await buildProjectContextBundle(project.path, project.name);
      return Response.json(bundle.productTruth, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 404, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(
      /^\/api\/projects\/[^/]+\/company\/releases(?:\/generate|\/settings)?\/?$/
    )
  ) {
    const parts = url.pathname.split("/").filter(Boolean);
    const projectName = decodeURIComponent(parts[2]);
    const subAction = parts[5] || "";
    try {
      const project = await projectManager.getProject(projectName);
      const relAuth = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "blackboard",
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
        isReadOnly: req.method === "GET",
      });
      if (!relAuth.allowed) {
        return Response.json(
          { detail: relAuth.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (req.method === "GET" && !subAction) {
        const overview = await companyService.getReleaseOverview(project.path, project.name);
        return Response.json(overview, { headers: CORS_HEADERS });
      }
      if ((req.method === "PATCH" || req.method === "POST") && subAction === "settings") {
        const body = (await req.json().catch(() => ({}))) as {
          autoTriggerOnCommit?: boolean;
          autoTriggerAgents?: boolean;
        };
        const updated = await companyService.updateCompanyAutomationSettings(project.path, body);
        return Response.json({ success: true, ...updated }, { headers: CORS_HEADERS });
      }
      if (req.method === "POST" && subAction === "generate") {
        const dispatch = await companyService.triggerReleaseNotesRun(project.path, project.name);
        const status = dispatch.dispatched ? 200 : dispatch.needsModelSetup ? 422 : 502;
        return Response.json(
          { success: dispatch.dispatched, dispatch },
          { status, headers: CORS_HEADERS }
        );
      }
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/integrations\/bind\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        provider?: string;
        integration?: string;
        connectionSlug?: string;
        slug?: string;
        targetAgentIds?: string[];
      };
      const integration = typeof body.integration === "string" ? body.integration.trim() : "";
      const connectionSlug =
        (typeof body.connectionSlug === "string" && body.connectionSlug.trim()) ||
        (typeof body.slug === "string" && body.slug.trim()) ||
        "";
      if (!integration || !connectionSlug) {
        return Response.json(
          { detail: "Both 'integration' and 'connectionSlug' are required." },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const result = await companyService.bindIntegrationAcrossTeam(project.path, project.name, {
        provider: typeof body.provider === "string" ? body.provider : "composio",
        integration,
        connectionSlug,
        targetAgentIds: Array.isArray(body.targetAgentIds) ? body.targetAgentIds : undefined,
      });
      for (const agId of result.boundAgentIds) {
        const spec = result.specsByAgentId[agId];
        broadcastAgentChanged(
          project.path,
          agId,
          spec && typeof spec.workflowId === "string" ? spec.workflowId : undefined
        );
        if (spec) {
          const specBroadcast = {
            type: "company_agent_spec_updated",
            project: project.name,
            agentId: agId,
            spec,
            timestamp: Date.now(),
          };
          for (const send of activeSockets) {
            send(specBroadcast);
          }
        }
      }
      return Response.json({ success: true, ...result }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/agents\/[^/]+\/spec$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const agentId = decodeURIComponent(parts[6]);
    try {
      const project = await projectManager.getProject(projectName);
      if (req.method === "GET") {
        const spec = await companyService.getAgentSpec(project.path, project.name, agentId);
        return Response.json({ success: true, spec }, { headers: CORS_HEADERS });
      }
      if (req.method === "PUT" || req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const spec = await companyService.updateAgentSpec(
          project.path,
          project.name,
          agentId,
          body
        );
        broadcastAgentChanged(
          project.path,
          agentId,
          typeof spec.workflowId === "string" ? spec.workflowId : undefined
        );
        const specBroadcast = {
          type: "company_agent_spec_updated",
          project: project.name,
          agentId,
          spec,
          timestamp: Date.now(),
        };
        for (const send of activeSockets) {
          send(specBroadcast);
        }
        return Response.json({ success: true, spec }, { headers: CORS_HEADERS });
      }
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.startsWith("/api/projects/") && url.pathname.includes("/company/")) {
    const companyRouteRes = await handleAgentaCompanyRoute({
      req,
      url,
      projectManager,
      modelsService,
      corsHeaders: CORS_HEADERS,
    });
    if (companyRouteRes) {
      return companyRouteRes;
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/tools(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    try {
      const project = await projectManager.getProject(projectName);
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const result = await companyService.proxyToolsRequest(
        project.path,
        project.name,
        subPath,
        req.method,
        body,
        extractAgentaSessionHint(req)
      );
      if (result.status === 204) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/mcp(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    try {
      const project = await projectManager.getProject(projectName);
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const result = await companyService.proxyMcpRequest(
        project.path,
        project.name,
        subPath,
        req.method,
        body
      );
      if (result.status === 204) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/skills(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    try {
      const project = await projectManager.getProject(projectName);
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const result = await companyService.proxySkillsRequest(
        project.path,
        project.name,
        subPath,
        req.method,
        body
      );
      if (result.status === 204) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/triggers(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    try {
      const project = await projectManager.getProject(projectName);
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const result = await companyService.proxyTriggersRequest(
        project.path,
        project.name,
        subPath,
        req.method,
        body
      );
      if (result.status === 204) {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/mounts(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    try {
      const project = await projectManager.getProject(projectName);
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const actorAgentId = req.headers.get("x-agenta-agent-id");
      const result = await companyService.proxyMountsRequest(
        project.path,
        project.name,
        subPath,
        req.method,
        body,
        actorAgentId
      );
      if (result.rawBody !== undefined) {
        return new Response(result.rawBody, {
          status: result.status,
          headers: {
            ...CORS_HEADERS,
            ...(result.headers || {}),
          },
        });
      }
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  const dashboardsMatch = url.pathname.match(
    /^\/api\/projects\/([^/]+)\/company\/dashboards(?:\/([^/]+))?\/?$/
  );
  if (dashboardsMatch) {
    const projectName = decodeURIComponent(dashboardsMatch[1]);
    const targetDept = dashboardsMatch[2] ? decodeURIComponent(dashboardsMatch[2]) : "";
    const sessionHint = extractAgentaSessionHint(req);
    try {
      const project = await projectManager.getProject(projectName);
      if (!targetDept && req.method === "GET") {
        const dashboards = await companyService.listDepartmentDashboards(
          project.path,
          project.name,
          sessionHint
        );
        return Response.json({ dashboards }, { headers: CORS_HEADERS });
      }
      if (targetDept && req.method === "GET") {
        const result = await companyService.getDepartmentDashboard(
          project.path,
          project.name,
          targetDept,
          sessionHint
        );
        return Response.json(result, { headers: CORS_HEADERS });
      }
      if (targetDept && (req.method === "PUT" || req.method === "POST")) {
        const body = await req.json().catch(() => ({}));
        const payload =
          body && typeof body === "object" && "dashboard" in body
            ? (body as Record<string, unknown>).dashboard
            : body;
        const saved = await companyService.saveDepartmentDashboard(
          project.path,
          project.name,
          targetDept,
          payload,
          sessionHint
        );
        const wsPayload = {
          type: "company_dashboard_updated",
          project: project.name,
          department: saved.dashboard.department,
          dashboard: saved.dashboard,
          timestamp: Date.now(),
        };
        for (const send of activeSockets) {
          send(wsPayload);
        }
        return Response.json(saved, { headers: CORS_HEADERS });
      }
      return Response.json(
        { detail: "Method not allowed" },
        { status: 405, headers: CORS_HEADERS }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.startsWith("Unknown dashboard department") ? 400 : 500;
      return Response.json({ detail: msg }, { status, headers: CORS_HEADERS });
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/dashboard-artifact\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const dept = url.searchParams.get("dept") || "hq";
    const artifactPath = url.searchParams.get("path") || "";
    const agentId = url.searchParams.get("agentId") || undefined;
    const wantsRaw =
      url.searchParams.get("raw") === "1" ||
      url.searchParams.get("raw") === "true" ||
      isBinaryMediaPath(artifactPath);
    const sessionHint = extractAgentaSessionHint(req);
    try {
      const project = await projectManager.getProject(projectName);
      if (wantsRaw) {
        const mediaRes = await companyService.getDepartmentArtifactBytes(
          project.path,
          project.name,
          dept,
          artifactPath,
          sessionHint,
          agentId
        );
        if (!mediaRes.found || !mediaRes.bytes) {
          return Response.json(
            { detail: `Artifact not found: ${artifactPath}` },
            { status: 404, headers: CORS_HEADERS }
          );
        }
        const total = mediaRes.bytes.byteLength;
        const mimeType =
          getMediaMimeType(mediaRes.path) || mediaRes.contentType || "application/octet-stream";
        const safeFileName = (mediaRes.path.split("/").pop() || "artifact").replace(
          /["\\\r\n]/g,
          "_"
        );
        const dispositionMode =
          url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true"
            ? "attachment"
            : "inline";
        const dispositionHeader = `${dispositionMode}; filename="${safeFileName}"`;
        const rangeHeader = req.headers.get("range");
        const parsedRange = parseByteRangeHeader(rangeHeader, total);
        if (parsedRange === "invalid") {
          return new Response(null, {
            status: 416,
            headers: {
              ...CORS_HEADERS,
              "Content-Range": `bytes */${total}`,
            },
          });
        }
        if (parsedRange) {
          const slice = mediaRes.bytes.subarray(parsedRange.start, parsedRange.end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              ...CORS_HEADERS,
              "Content-Type": mimeType,
              "Content-Disposition": dispositionHeader,
              "Accept-Ranges": "bytes",
              "Content-Range": `bytes ${parsedRange.start}-${parsedRange.end}/${total}`,
              "Content-Length": String(slice.byteLength),
              "Cache-Control": "private, max-age=60",
            },
          });
        }
        return new Response(mediaRes.bytes, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": mimeType,
            "Content-Disposition": dispositionHeader,
            "Accept-Ranges": "bytes",
            "Content-Length": String(total),
            "Cache-Control": "private, max-age=60",
          },
        });
      }

      const result = await companyService.getDepartmentArtifact(
        project.path,
        project.name,
        dept,
        artifactPath,
        sessionHint,
        agentId
      );
      if (!result.found) {
        return Response.json(
          { detail: `Artifact not found: ${artifactPath}` },
          { status: 404, headers: CORS_HEADERS }
        );
      }
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/inspect\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const authCheck = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "crbn_demo",
        toolInput: { op: "inspect" },
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
      });
      if (!authCheck.allowed) {
        return Response.json(
          { detail: authCheck.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const body = (await req.json().catch(() => ({}))) as { route?: string; baseUrl?: string };
      const res = await companyService.inspectDemoRoute(project.path, project.name, {
        route: body.route,
        baseUrl: body.baseUrl,
      });
      if (!res.inspection) {
        return Response.json(
          {
            success: false,
            detail: "No running preview server or live_url available to inspect.",
          },
          { status: 503, headers: CORS_HEADERS }
        );
      }
      return Response.json(
        {
          success: true,
          targetUrl: res.inspection.targetUrl,
          route: res.inspection.route,
          title: res.inspection.title,
          headings: res.inspection.headings,
          interactiveElements: res.inspection.interactiveElements,
          looksEmpty: res.inspection.looksEmpty,
          screenshotPath: res.inspection.screenshot ? res.inspection.screenshot.relPath : null,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/demo\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        op?: "record" | "screenshot";
        route?: string;
        baseUrl?: string;
        aspect?: "16:9" | "9:16";
        hookText?: string;
        ctaText?: string;
        steps?: DemoActionStep[];
        captions?: DemoCaptionEntry[];
        voiceoverRelPath?: string;
        outRelPath?: string;
      };
      const authCheck = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "crbn_demo",
        toolInput: { op: body.op || "record" },
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
      });
      if (!authCheck.allowed) {
        return Response.json(
          { detail: authCheck.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (body.op === "screenshot") {
        const shotResult = await companyService.produceRouteScreenshotAsset(
          project.path,
          project.name,
          {
            route: body.route,
            baseUrl: body.baseUrl,
            aspect: body.aspect,
            outRelPath: body.outRelPath,
          }
        );
        if (!shotResult.asset) {
          return Response.json(
            {
              success: false,
              detail:
                "Could not capture route screenshot (ensure preview server or live_url + Chromium are available).",
              targetUrl: shotResult.targetUrl,
            },
            { status: 503, headers: CORS_HEADERS }
          );
        }
        return Response.json(
          {
            success: true,
            mode: "screenshot",
            path: shotResult.asset.relPath,
            mimeType: shotResult.asset.mimeType,
            size: shotResult.asset.bytes.byteLength,
            uploaded: shotResult.uploaded,
            targetUrl: shotResult.targetUrl,
          },
          { headers: CORS_HEADERS }
        );
      }
      const result = await companyService.produceDemoVideoAsset(project.path, project.name, body);
      if (!result.asset) {
        return Response.json(
          {
            success: false,
            detail:
              result.error ||
              "Could not capture live demo video (ensure preview server or live_url + Chromium/FFmpeg are running).",
            ...(result.availableElements ? { availableElements: result.availableElements } : {}),
            targetUrl: result.targetUrl,
          },
          { status: result.error ? 422 : 503, headers: CORS_HEADERS }
        );
      }
      return Response.json(
        {
          success: true,
          path: result.asset.relPath,
          keyframes: result.keyframePaths,
          usedPlaywright: result.usedPlaywright,
          mimeType: result.asset.mimeType,
          size: result.asset.bytes.byteLength,
          uploaded: result.uploaded,
          targetUrl: result.targetUrl,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/media\/render\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        mode?: "card" | "carousel" | "compose";
        cardSpec?: BrandedCardSpec;
        carouselSpec?: CarouselDeckSpec;
        storySpec?: StoryVideoSpec;
        outRelPath?: string;
      };
      const authCheck = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "crbn_media",
        toolInput: { op: body.mode || "card" },
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
      });
      if (!authCheck.allowed) {
        return Response.json(
          { detail: authCheck.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (body.mode === "compose" && body.storySpec) {
        const composed = await companyService.produceComposedStoryVideoAsset(
          project.path,
          project.name,
          {
            spec: body.storySpec,
            outRelPath: body.outRelPath,
          }
        );
        if (!composed.asset) {
          return Response.json(
            {
              success: false,
              detail:
                "Could not compose story video (verify scene paths and FFmpeg availability).",
            },
            { status: 503, headers: CORS_HEADERS }
          );
        }
        return Response.json(
          {
            success: true,
            path: composed.asset.relPath,
            keyframePaths: composed.keyframePaths,
            sceneCount: composed.sceneCount,
          },
          { headers: CORS_HEADERS }
        );
      }
      const result = await companyService.produceBrandedMediaAssets(project.path, project.name, {
        mode: body.mode === "carousel" ? "carousel" : "card",
        cardSpec: body.cardSpec,
        carouselSpec: body.carouselSpec,
        outRelPath: body.outRelPath,
      });
      return Response.json(
        {
          success: result.assets.length > 0,
          assets: result.assets.map((a) => ({
            path: a.relPath,
            fileName: a.fileName,
            mimeType: a.mimeType,
            size: a.bytes.byteLength,
          })),
          uploadedPaths: result.uploadedPaths,
        },
        { status: result.assets.length > 0 ? 200 : 503, headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/research\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        source?: string;
        query?: string;
        url?: string;
        runId?: string;
        runA?: string;
        runB?: string;
        ids?: string[];
        platform?: string;
        sort?: "top" | "newest" | "longest_running";
        areas?: string[];
        handles?: Record<string, string>;
        maxCredits?: number;
        limit?: number;
        minDaysActive?: number;
        includeComments?: boolean;
      };
      const callerRole = req.headers.get("x-crbn-agent-role")?.trim();
      const authCheck = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "crbn_research",
        toolInput: { source: body.source || "serp" },
        callerRole,
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
      });
      if (!authCheck.allowed) {
        return Response.json(
          { detail: authCheck.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const validSources: Record<string, ResearchSource> = {
        reddit: "reddit",
        hn: "hn",
        youtube: "youtube",
        producthunt: "producthunt",
        "ad-library": "ad-library",
        ad_library: "ad-library",
        serp: "serp",
        "seo-audit": "seo-audit",
        seo_audit: "seo-audit",
        teardown: "teardown",
        diff: "diff",
        evidence: "evidence",
        content: "content",
      };
      const normalizedRawSource = String(body.source || "serp").trim().toLowerCase();
      const source = validSources[normalizedRawSource] || "serp";
      const bundle =
        source === "seo-audit"
          ? await buildProjectContextBundle(project.path, project.name)
          : null;
      const result = await runCompanyResearch({
        source,
        query: body.query,
        url: body.url,
        runId: body.runId,
        runA: body.runA,
        runB: body.runB,
        ids: Array.isArray(body.ids) ? body.ids : undefined,
        platform: body.platform,
        sort: body.sort,
        areas: Array.isArray(body.areas) ? (body.areas as never) : undefined,
        handles: body.handles && typeof body.handles === "object" ? body.handles : undefined,
        maxCredits: body.maxCredits,
        limit: body.limit,
        minDaysActive: body.minDaysActive,
        includeComments: body.includeComments,
        projectPath: project.path,
        agentId: callerRole || "growth",
        productTruth: bundle?.productTruth,
      });
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/leads\/?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      if (req.method === "GET") {
        const getAuth = await authorizeCompanyHttpToolCall({
          projectPath: project.path,
          tool: "crbn_leads",
          callerRole: req.headers.get("x-crbn-agent-role"),
          isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
          isReadOnly: true,
        });
        if (!getAuth.allowed) {
          return Response.json(
            { detail: getAuth.detail },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        const stage = url.searchParams.get("stage") || undefined;
        const minScoreRaw = url.searchParams.get("minScore");
        const minScore = minScoreRaw ? Number(minScoreRaw) : undefined;
        const query = url.searchParams.get("q") || undefined;
        const leads = await listLeads(project.path, { stage, minScore, query });
        return Response.json({ count: leads.length, leads }, { headers: CORS_HEADERS });
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as {
          action?:
            | "discover"
            | "enrich"
            | "upsert"
            | "suppress"
            | "list"
            | "sync-crm"
            | "sync_crm"
            | "sync";
          query?: string;
          limit?: number;
          target?: string;
          domain?: string;
          lead?: LeadUpsertInput;
          leads?: LeadUpsertInput[];
          stage?: string;
          minScore?: number;
          provider?: "hubspot" | "attio";
        };
        const action = body.action || "list";
        const authCheck = await authorizeCompanyHttpToolCall({
          projectPath: project.path,
          tool: "crbn_leads",
          toolInput: { action },
          callerRole: req.headers.get("x-crbn-agent-role"),
          isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
        });
        if (!authCheck.allowed) {
          return Response.json(
            { detail: authCheck.detail },
            { status: 403, headers: CORS_HEADERS }
          );
        }
        if (action === "discover") {
          const res = await discoverLeads(project.path, body.query || "", { limit: body.limit });
          companyService.scheduleContextSync(project.path, project.name, undefined, 400);
          return Response.json(res, { headers: CORS_HEADERS });
        }
        if (action === "enrich") {
          const res = await enrichLead(project.path, body.target || body.domain || "");
          if (res.enriched) {
            companyService.scheduleContextSync(project.path, project.name, undefined, 400);
          }
          return Response.json(res, { status: res.enriched ? 200 : 400, headers: CORS_HEADERS });
        }
        if (action === "upsert") {
          const list = Array.isArray(body.leads)
            ? body.leads
            : body.lead
            ? [body.lead]
            : [];
          const res = await upsertLeads(project.path, list);
          companyService.scheduleContextSync(project.path, project.name, undefined, 400);
          return Response.json(res, { headers: CORS_HEADERS });
        }
        if (action === "suppress") {
          const rawBody = body as Record<string, unknown>;
          const res = await suppressLead(project.path, {
            email: typeof rawBody.email === "string" ? rawBody.email : undefined,
            domain: typeof rawBody.domain === "string" ? rawBody.domain : body.target,
            reason: typeof rawBody.reason === "string" ? rawBody.reason : "do_not_contact",
          });
          return Response.json(res, { headers: CORS_HEADERS });
        }
        if (action === "sync-crm" || action === "sync_crm" || action === "sync") {
          const res = await syncLeadsToCrm(project.path, { provider: body.provider });
          return Response.json(res, { headers: CORS_HEADERS });
        }
        const leads = await listLeads(project.path, {
          stage: body.stage,
          minScore: body.minScore,
          query: body.query,
        });
        return Response.json({ count: leads.length, leads }, { headers: CORS_HEADERS });
      }
      return Response.json(
        { detail: "Method not allowed" },
        { status: 405, headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/readiness\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const sessionHint = extractAgentaSessionHint(req);
    try {
      const project = await projectManager.getProject(projectName);
      const readiness = await companyService.getCompanyReadiness(
        project.path,
        project.name,
        sessionHint
      );
      return Response.json(readiness, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    (url.pathname === "/api/preview/probe" || url.pathname === "/api/preview/probe/") &&
    req.method === "GET"
  ) {
    const probe = await probePreviewEndpoints({
      frontendUrl: url.searchParams.get("frontendUrl"),
      frontendPort: url.searchParams.get("frontendPort"),
      backendUrl: url.searchParams.get("backendUrl"),
      backendPort: url.searchParams.get("backendPort"),
    });
    return Response.json(probe, { headers: CORS_HEADERS });
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/preflight\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        campaign?: Partial<AdCampaignPayload>;
        autoDispatchWiring?: boolean;
      };
      const bundle = await buildProjectContextBundle(project.path, project.name);
      const preflight = await runPreAdPreflightCheck({
        productTruth: bundle.productTruth,
        campaign: body.campaign || {},
      });
      let wiringDispatch: { dispatched: boolean; queued?: boolean; reason?: string } | null = null;
      if (!preflight.passed && body.autoDispatchWiring && preflight.engineeringWiringTask) {
        wiringDispatch = await companyService.dispatchTaskToEngineering({
          projectPath: project.path,
          projectName: project.name,
          promptText: `${preflight.engineeringWiringTask.title}\n\n${preflight.engineeringWiringTask.description}`,
        });
      }
      return Response.json(
        { ...preflight, wiringDispatch },
        { status: preflight.passed ? 200 : 422, headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/campaigns\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const campaigns = await listAdCampaigns(project.path);
      return Response.json({ count: campaigns.length, campaigns }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/kill-switch\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        campaignId?: string;
        metrics?: AdVariantMetricsInput[];
      };
      if (!body.campaignId) {
        return Response.json(
          { detail: "campaignId is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const evalRes = await evaluateAdKillSwitch(
        project.path,
        body.campaignId,
        Array.isArray(body.metrics) ? body.metrics : [],
        { emitEvent: false }
      );
      if (!evalRes) {
        return Response.json(
          { detail: `Campaign not found: ${body.campaignId}` },
          { status: 404, headers: CORS_HEADERS }
        );
      }
      if (evalRes.auto_paused.length > 0) {
        companyService.emitUiEvent({
          type: "ad_kill_switch_triggered",
          project: project.name,
          campaignId: evalRes.campaign_id,
          autoPaused: evalRes.auto_paused,
          timestamp: Date.now(),
        });
        await companyService
          .emitProjectCompanyEvent(project.path, project.name, {
            topic: "ad.kill_switch_triggered",
            producer: "growth",
            isRootTrigger: !verifyInternalLlmProxyAuth(req, url.pathname),
            actorRole: req.headers.get("x-crbn-agent-role"),
            payload: {
              campaign_id: evalRes.campaign_id,
              campaign_status: evalRes.campaign_status,
              auto_paused: evalRes.auto_paused,
            },
          })
          .catch(() => {});
      }
      return Response.json(evalRes, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/ads\/health-check\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        metricsByCampaignId?: Record<string, AdVariantMetricsInput[]>;
      };
      const result = await companyService.runScheduledAdHealthCheck(
        project.path,
        project.name,
        body.metricsByCampaignId || {}
      );
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/events\/?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const evtAuth = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "blackboard",
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
        isReadOnly: req.method === "GET",
      });
      if (!evtAuth.allowed) {
        return Response.json(
          { detail: evtAuth.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (req.method === "GET") {
        const topic = url.searchParams.get("topic") || undefined;
        const limitRaw = url.searchParams.get("limit");
        const limit = limitRaw ? Number(limitRaw) : undefined;
        const res = await listCompanyEvents(project.path, { topic, limit });
        return Response.json(res, { headers: CORS_HEADERS });
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as {
          topic?: string;
          producer?: string;
          payload?: Record<string, unknown>;
          hop_count?: number;
          correlation_id?: string;
        };
        const rawTopic = String(body.topic || "").trim() as CompanyEventTopic;
        if (!(rawTopic in EVENT_SUBSCRIBERS_BY_TOPIC)) {
          return Response.json(
            { detail: `Unsupported company event topic: "${body.topic || ""}"` },
            { status: 400, headers: CORS_HEADERS }
          );
        }
        const evt = await companyService.emitProjectCompanyEvent(project.path, project.name, {
          topic: rawTopic,
          producer: body.producer || "system",
          actorRole: req.headers.get("x-crbn-agent-role"),
          payload: body.payload,
          hop_count: body.hop_count,
          correlation_id: body.correlation_id,
        });
        return Response.json(
          { event: evt },
          { status: evt.status === "dead_lettered" ? 422 : 200, headers: CORS_HEADERS }
        );
      }
      return Response.json(
        { detail: "Method not allowed" },
        { status: 405, headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/governance\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const status = await companyService.getCompanyGovernanceStatus(project.path);
      return Response.json(status, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/spend\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        agentId?: string;
        category?: SpendCategory;
        amountUsd?: number;
        tokens?: number;
        detail?: string;
      };
      const category: SpendCategory =
        body.category === "media" || body.category === "ads" ? body.category : "llm";
      const res = await companyService.recordCompanySpend(project.path, project.name, {
        agentId: body.agentId || "ops",
        category,
        amountUsd: Number(body.amountUsd || 0),
        tokens: body.tokens,
        detail: body.detail,
      });
      return Response.json(res, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/launch-pack\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const rawRel = (url.searchParams.get("path") || "").trim();
    if (!rawRel) {
      return Response.json(
        { detail: "path query parameter is required" },
        { status: 400, headers: CORS_HEADERS }
      );
    }
    try {
      const project = await projectManager.getProject(projectName);
      let relPath = "";
      let absPath = "";
      try {
        const norm = normalizeWorkspaceRelPath(project.path, rawRel);
        relPath = norm.relPath;
        absPath = norm.absPath;
      } catch (pathErr) {
        return Response.json(
          { detail: pathErr instanceof Error ? pathErr.message : "Invalid launch pack path" },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      if (!relPath || isProtectedWorkspaceRelPath(relPath) || !relPath.startsWith("company/")) {
        return Response.json(
          { detail: "Launch pack path must reside under company/" },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      await assertNoSymlinkChain(project.path, absPath);
      if (!fsSync.existsSync(absPath)) {
        return Response.json(
          { detail: `Launch pack file not found: ${relPath}` },
          { status: 404, headers: CORS_HEADERS }
        );
      }
      const bytes = await fs.readFile(absPath);
      const ext = path.extname(relPath).toLowerCase();
      const contentType =
        ext === ".csv"
          ? "text/csv; charset=utf-8"
          : ext === ".json"
          ? "application/json; charset=utf-8"
          : "text/markdown; charset=utf-8";
      const fileName = path.basename(relPath).replace(/[^a-zA-Z0-9._-]/g, "_");
      return new Response(bytes, {
        status: 200,
        headers: {
          ...CORS_HEADERS,
          "Content-Type": contentType,
          "Content-Disposition": `attachment; filename="${fileName}"`,
        },
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/lease\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        holder?: string;
        ttlMs?: number;
      };
      const lease = await renewWorkspaceActiveLease(
        project.path,
        body.holder || "local_studio",
        body.ttlMs
      );
      return Response.json({ lease }, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/status\/?$/) &&
    req.method === "GET"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const status = await inspectWakeupSyncState(project.path);
      return Response.json(status, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/git-sync\/reconcile\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const body = (await req.json().catch(() => ({}))) as {
        action?: WakeupSyncAction;
        branchRef?: string;
      };
      if (!body.action) {
        return Response.json(
          { detail: "action is required" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const res = await applyWakeupSyncAction(project.path, {
        action: body.action,
        branchRef: body.branchRef,
      });
      return Response.json(res, {
        status: res.success ? 200 : 409,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/dispatch-engineering\/?$/) &&
    req.method === "POST"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const project = await projectManager.getProject(projectName);
      const authCheck = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "crbn_engineering",
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
        isReadOnly: false,
      });
      if (!authCheck.allowed) {
        return Response.json(
          { detail: authCheck.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const body = (await req.json().catch(() => ({}))) as {
        prompt?: string;
        description?: string;
        title?: string;
        taskId?: string;
      };
      const promptText =
        (typeof body.prompt === "string" && body.prompt.trim()) ||
        [body.title, body.description].filter(Boolean).join("\n\n").trim();
      const result = await companyService.dispatchTaskToEngineering({
        projectPath: project.path,
        projectName: project.name,
        promptText,
        taskId: typeof body.taskId === "string" ? body.taskId : undefined,
      });
      return Response.json(result, {
        status: result.dispatched ? 200 : 409,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    url.pathname.match(/^\/api\/projects\/[^/]+\/company\/live-url\/?$/) &&
    req.method === "PATCH"
  ) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    try {
      const body = (await req.json().catch(() => ({}))) as {
        live_url?: string | null;
        url?: string | null;
      };
      const rawUrl = body.live_url !== undefined ? body.live_url : body.url ?? null;
      const updatedProject = await projectManager.setLiveUrl(projectName, rawUrl);
      companyService.invalidateProjectDeploymentCache(rawUrl);
      const bundle = await buildProjectContextBundle(
        updatedProject.path,
        updatedProject.name,
        undefined,
        undefined,
        undefined,
        {
          probeDeployment: Boolean(updatedProject.live_url),
        }
      );
      companyService.scheduleContextSync(
        updatedProject.path,
        updatedProject.name,
        undefined,
        250
      );
      return Response.json(
        {
          success: true,
          live_url: updatedProject.live_url ?? null,
          deployment: bundle.productTruth.deployment,
          stage: bundle.productTruth.stage,
        },
        { headers: CORS_HEADERS }
      );
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 400, headers: CORS_HEADERS }
      );
    }
  }

  if (url.pathname.match(/^\/api\/projects\/[^/]+\/company\/blackboard(\/.*)?$/)) {
    const parts = url.pathname.split("/");
    const projectName = decodeURIComponent(parts[3]);
    const subPath = `/${parts.slice(6).join("/")}${url.search || ""}`;
    const sessionHint = extractAgentaSessionHint(req);
    try {
      const project = await projectManager.getProject(projectName);
      const bbAuth = await authorizeCompanyHttpToolCall({
        projectPath: project.path,
        tool: "blackboard",
        callerRole: req.headers.get("x-crbn-agent-role"),
        isInternalAgentRequest: verifyInternalLlmProxyAuth(req, url.pathname),
        isReadOnly: req.method === "GET" || req.method === "HEAD",
      });
      if (!bbAuth.allowed) {
        return Response.json(
          { detail: bbAuth.detail },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const body =
        req.method !== "GET" && req.method !== "HEAD"
          ? await req.json().catch(() => undefined)
          : undefined;
      const result = await companyService.proxyBlackboardRequest(
        project.path,
        subPath,
        req.method,
        body,
        sessionHint,
        { actorRole: req.headers.get("x-crbn-agent-role") }
      );
      return Response.json(result.data, {
        status: result.status,
        headers: CORS_HEADERS,
      });
    } catch (err) {
      return Response.json(
        { detail: err instanceof Error ? err.message : String(err) },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  if (
    (url.pathname === "/api/media-proxy" || url.pathname === "/api/media-proxy/") &&
    req.method === "POST"
  ) {
    if (!verifyInternalLlmProxyAuth(req, url.pathname)) {
      return Response.json(
        { error: "unauthorized", detail: "Valid internal bearer token required." },
        { status: 401, headers: CORS_HEADERS }
      );
    }
    const body = (await req.json().catch(() => ({}))) as {
      action?: GeminiMediaAction;
      text?: string;
      voice?: string;
      preferWav?: boolean;
      prompt?: string;
      progression?: string;
      aspect?: string;
      durationSec?: number;
      quality?: string;
      model?: string;
      size?: string;
      referenceImageRelPath?: string;
      referenceImageRelPaths?: string[];
      lastFrameImageRelPath?: string;
      outRelPath?: string;
      projectName?: string;
      agentId?: string;
    };
    const validActions: Record<GeminiMediaAction, GeminiMediaAction> = {
      tts: "tts",
      image: "image",
      "bg-image": "bg-image",
      music: "music",
      "ai-clip": "ai-clip",
      models: "models",
    };
    const action = validActions[body.action || "tts"] || "tts";
    const targetProjectName =
      body.projectName || req.headers.get("x-crbn-project") || undefined;
    let resolvedProjectPath: string | null = null;
    if (targetProjectName) {
      const proj = await projectManager.getProject(targetProjectName).catch(() => null);
      if (proj) {
        resolvedProjectPath = proj.path;
      }
    }
    const mediaAuthCheck = await authorizeCompanyHttpToolCall({
      projectPath: resolvedProjectPath,
      tool: "crbn_media",
      toolInput: { op: action },
      callerRole: req.headers.get("x-crbn-agent-role"),
      isInternalAgentRequest: true,
    });
    if (!mediaAuthCheck.allowed) {
      return Response.json(
        {
          error: "forbidden",
          detail: mediaAuthCheck.detail,
        },
        { status: 403, headers: CORS_HEADERS }
      );
    }
    const estimatedMediaCost = estimateGeminiStudioCostUsd({
      action,
      model: body.model,
      quality: body.quality,
      durationSec: body.durationSec,
    });
    if (action !== "models" && resolvedProjectPath) {
      const [policy, dailySpend] = await Promise.all([
        loadProjectPolicyConfig(resolvedProjectPath),
        getDailySpendSummary(resolvedProjectPath),
      ]);
      const mediaGate = evaluatePolicyGate({
        action: "media_proxy",
        policy,
        dailySpend,
        estimatedCostUsd: estimatedMediaCost,
      });
      if (!mediaGate.allowed_autonomous) {
        return Response.json(
          {
            error: "policy_gate_blocked",
            tier: mediaGate.tier,
            upgraded_to_red: mediaGate.upgraded_to_red,
            detail: mediaGate.reason,
          },
          { status: 403, headers: CORS_HEADERS }
        );
      }
    }
    const loadSafeWorkspaceImage = async (
      relInput: string | undefined
    ): Promise<GeminiReferenceImageInput | null> => {
      if (!relInput || !resolvedProjectPath) return null;
      const cleanRef = relInput.replace(/^agent-files\/+/, "").replace(/^\/+/, "");
      if (!cleanRef || cleanRef.includes("..")) return null;
      const safeRoot = path.resolve(resolvedProjectPath);
      const refAbs = path.resolve(resolvedProjectPath, cleanRef);
      if (!refAbs.startsWith(safeRoot + path.sep) || !fsSync.existsSync(refAbs)) {
        return null;
      }
      return {
        bytes: new Uint8Array(await fs.readFile(refAbs)),
        mimeType: getMediaMimeType(refAbs) || "image/png",
      };
    };

    const refRelCandidates = [
      ...(Array.isArray(body.referenceImageRelPaths) ? body.referenceImageRelPaths : []),
      ...(body.referenceImageRelPath ? [body.referenceImageRelPath] : []),
    ];
    const referenceImages: GeminiReferenceImageInput[] = [];
    for (const relRef of refRelCandidates) {
      const loaded = await loadSafeWorkspaceImage(relRef);
      if (loaded) referenceImages.push(loaded);
    }
    const lastFrameImage = await loadSafeWorkspaceImage(body.lastFrameImageRelPath);

    const sessionHint =
      typeof extractAgentaSessionHint === "function" ? extractAgentaSessionHint(req) : undefined;
    const agentaAccessToken =
      sessionHint?.accessToken ||
      (typeof ctx.authService?.resolveActiveAgentaAccessToken === "function"
        ? await ctx.authService.resolveActiveAgentaAccessToken()
        : null);

    const preferWav =
      body.preferWav ??
      Boolean(body.outRelPath && body.outRelPath.trim().toLowerCase().endsWith(".wav"));

    const proxyRes = await handleMediaProxyRequest({
      action,
      text: body.text,
      voice: body.voice,
      preferWav,
      prompt: body.prompt,
      progression: body.progression,
      aspect: body.aspect,
      durationSec: body.durationSec,
      quality: body.quality,
      model: body.model,
      size: body.size,
      referenceImages,
      lastFrameImage,
      projectPath: resolvedProjectPath || undefined,
      projectName: targetProjectName,
      agentId: body.agentId || req.headers.get("x-crbn-agent-role") || "creative",
      agentaAccessToken,
      modelsService,
    });

    if (action === "models" && proxyRes.status === 200 && typeof proxyRes.body === "string") {
      try {
        const parsedCaps = JSON.parse(proxyRes.body) as Record<string, unknown>;
        return Response.json(parsedCaps, { headers: CORS_HEADERS });
      } catch {}
    }

    let savedKeyframeRelPath: string | null = null;
    if (
      proxyRes.status === 200 &&
      resolvedProjectPath &&
      targetProjectName &&
      action !== "models"
    ) {
      if (estimatedMediaCost > 0) {
        await companyService
          .recordCompanySpend(resolvedProjectPath, targetProjectName, {
            agentId: body.agentId || "creative",
            category: "media",
            amountUsd: estimatedMediaCost,
            detail: `media-proxy:${action}${proxyRes.modelUsed ? `:${proxyRes.modelUsed}` : ""}`,
          })
          .catch(() => {});
      }
      if (action === "ai-clip" && proxyRes.keyframePngBytes && body.outRelPath) {
        const cleanOut = body.outRelPath.replace(/^agent-files\/+/, "").replace(/^\/+/, "");
        const canonicalClipRel = cleanOut.startsWith("company/")
          ? cleanOut
          : `company/${cleanOut}`;
        const kfRel = `${canonicalClipRel.replace(/\.[^.]+$/, "")}-keyframe-mid.png`;
        const upKf = await companyService
          .uploadDepartmentMediaAsset(
            resolvedProjectPath,
            targetProjectName,
            "growth",
            kfRel,
            proxyRes.keyframePngBytes
          )
          .catch(() => null);
        savedKeyframeRelPath = upKf?.path || kfRel;
      }
    }
    return new Response(proxyRes.body, {
      status: proxyRes.status,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": proxyRes.contentType,
        ...(savedKeyframeRelPath ? { "X-Crbn-Keyframe-Path": savedKeyframeRelPath } : {}),
        ...(proxyRes.modelUsed ? { "X-Crbn-Media-Model": proxyRes.modelUsed } : {}),
        ...(proxyRes.modeUsed ? { "X-Crbn-Media-Mode": proxyRes.modeUsed } : {}),
      },
    });
  }

  const wsToolMatch = url.pathname.match(
    /^\/api\/llm-proxy(?:\/p\/([^/]+))?(?:\/v1)?\/workspace-tool\/?$/
  );
  if (wsToolMatch && req.method === "POST") {
    if (!verifyInternalLlmProxyAuth(req, url.pathname)) {
      return Response.json(
        { ok: false, isError: true, error: "Unauthorized workspace bridge token" },
        { status: 401, headers: CORS_HEADERS }
      );
    }
    try {
      const body = (await req.json().catch(() => ({}))) as {
        project?: string;
        agentId?: string;
        agentSig?: string;
        tool?: string;
        input?: Record<string, unknown>;
        acceptAsyncJob?: boolean;
        idempotencyKey?: string;
      };
      const targetProjectName =
        (wsToolMatch[1] ? decodeURIComponent(wsToolMatch[1]) : "") ||
        (typeof body.project === "string" ? body.project.trim() : "") ||
        req.headers.get("x-crbn-project") ||
        "";
      if (!targetProjectName) {
        return Response.json(
          { ok: false, isError: true, error: "Missing target project name" },
          { status: 400, headers: CORS_HEADERS }
        );
      }
      const project = await projectManager.getProject(targetProjectName).catch(() => null);
      if (!project) {
        return Response.json(
          { ok: false, isError: true, error: `Workspace '${targetProjectName}' not found` },
          { status: 404, headers: CORS_HEADERS }
        );
      }
      const toolName = (typeof body.tool === "string" ? body.tool.trim() : "") as WorkspaceToolName;
      const rawActorAgentId =
        (typeof body.agentId === "string" && body.agentId.trim()) ||
        req.headers.get("x-crbn-agent") ||
        "ops";
      const rawAgentSig =
        (typeof body.agentSig === "string" && body.agentSig.trim()) ||
        req.headers.get("x-crbn-agent-sig") ||
        undefined;
      const actorCheck = verifyRemoteWorkspaceActor({
        expectedProject: project.name,
        projectPath: project.path,
        requestedProject: typeof body.project === "string" ? body.project : undefined,
        actorAgentId: rawActorAgentId,
        agentSig: rawAgentSig,
      });
      if (!actorCheck.allowed) {
        return Response.json(
          {
            ok: false,
            isError: true,
            error: actorCheck.reason || "Unauthorized remote agent identity.",
            content: [
              {
                type: "text",
                text: actorCheck.reason || "Unauthorized remote agent identity.",
              },
            ],
          },
          { status: 403, headers: CORS_HEADERS }
        );
      }
      const actorAgentId = actorCheck.canonicalRole;
      const executor = new LocalWorkspaceExecutor({
        projectPath: project.path,
        projectName: project.name,
        onFileMutated: async (notice) => {
          if (notice.dashboardDept) {
            const dash = await companyService
              .getDepartmentDashboard(project.path, project.name, notice.dashboardDept)
              .catch(() => null);
            if (dash?.dashboard) {
              const wsPayload = {
                type: "company_dashboard_updated",
                project: project.name,
                department: notice.dashboardDept,
                dashboard: dash.dashboard,
                timestamp: Date.now(),
              };
              for (const send of activeSockets) {
                send(wsPayload);
              }
            }
          }
          const ts = Date.now();
          for (const send of activeSockets) {
            send({
              type: "workspace_files_changed",
              project: project.name,
              paths: [notice.relPath],
              actor: notice.actorAgentId,
              timestamp: ts,
            });
            send({
              type: "file_changed",
              project: project.name,
              file: notice.relPath,
              timestamp: ts,
            });
          }
        },
      });
      const result = await executor.execute({
        tool: toolName,
        input: body.input && typeof body.input === "object" ? body.input : {},
        actorAgentId,
        acceptAsyncJob: Boolean(body.acceptAsyncJob),
        idempotencyKey:
          typeof body.idempotencyKey === "string" ? body.idempotencyKey : undefined,
      });
      return Response.json(result, { headers: CORS_HEADERS });
    } catch (err) {
      return Response.json(
        {
          ok: false,
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  const llmProxyProjectMatch = url.pathname.match(
    /^\/api\/llm-proxy\/p\/([^/]+)(\/v1(?:\/.*)?)$/
  );
  if (url.pathname.startsWith("/api/llm-proxy/v1") || llmProxyProjectMatch) {
    try {
      const [router, registry, configuredEffort] = await Promise.all([
        getOAuthLlmGatewayRouter(),
        modelsService.getRegistry(),
        modelsService.getSelectedReasoningEffort(),
      ]);
      const hintProjectName =
        (llmProxyProjectMatch ? decodeURIComponent(llmProxyProjectMatch[1]) : undefined) ||
        req.headers.get("x-crbn-project") ||
        url.searchParams.get("project") ||
        undefined;
      const preResolvedProj = hintProjectName
        ? await projectManager.getProject(hintProjectName).catch(() => null)
        : null;
      let projectAgentEfforts: Record<string, string> | undefined;
      if (preResolvedProj?.path) {
        try {
          const companyPath = path.join(preResolvedProj.path, ".80degrees_company.json");
          if (fsSync.existsSync(companyPath)) {
            const rawComp = JSON.parse(await fs.readFile(companyPath, "utf-8")) as {
              agentSpecs?: Record<string, { reasoningEffort?: unknown }>;
            };
            if (rawComp?.agentSpecs && typeof rawComp.agentSpecs === "object") {
              const map: Record<string, string> = {};
              for (const [k, spec] of Object.entries(rawComp.agentSpecs)) {
                if (typeof spec?.reasoningEffort === "string" && spec.reasoningEffort.trim()) {
                  map[k.trim().toLowerCase()] = spec.reasoningEffort.trim().toLowerCase();
                }
              }
              projectAgentEfforts = map;
            }
          }
        } catch {}
      }
      const rewrittenPath = llmProxyProjectMatch
        ? llmProxyProjectMatch[2]
        : url.pathname.slice("/api/llm-proxy".length) || "/v1/models";
      const rewrittenUrl = new URL(rewrittenPath + (url.search || ""), url.origin);
      const forwardedReq = new Request(rewrittenUrl.toString(), {
        method: req.method,
        headers: req.headers,
        body: req.method !== "GET" && req.method !== "HEAD" ? req.body : undefined,
        signal: req.signal,
      });
      const prepared = await prepareStudioParityGatewayRequestWithMeta(
        forwardedReq,
        registry,
        configuredEffort,
        projectAgentEfforts
      );
      const meterProjectName = hintProjectName || prepared.project || undefined;
      const meterProj =
        preResolvedProj ||
        (meterProjectName
          ? await projectManager.getProject(meterProjectName).catch(() => null)
          : null);
      const rawAgentId =
        req.headers.get("x-crbn-agent") ||
        req.headers.get("x-crbn-agent-role") ||
        prepared.agentId ||
        "ops";
      const meterAgentId = resolveProjectAgentRole(rawAgentId, meterProj?.path);

      const resolvedProxyModel = prepared.modelId
        ? resolveDynamicRegistryModel(registry, prepared.modelId)
        : undefined;
      const rawModelPrefix =
        prepared.modelId && prepared.modelId.includes("/")
          ? prepared.modelId.replace(/^crbn[^/]*\//i, "").split("/")[0] || ""
          : "";
      const providerForAuth = resolvedProxyModel?.provider || rawModelPrefix;
      const authStorage =
        "getAuthStorage" in modelsService && typeof modelsService.getAuthStorage === "function"
          ? await modelsService.getAuthStorage().catch(() => null)
          : null;
      const isBillableUserApiKey =
        !isFreeLocalLlmModel(prepared.modelId) &&
        isUserApiKeyBackedProvider(authStorage, providerForAuth);

      if (meterProj && req.method === "POST" && isBillableUserApiKey) {
        const [policy, dailySpend] = await Promise.all([
          loadProjectPolicyConfig(meterProj.path),
          getDailySpendSummary(meterProj.path),
        ]);
        const llmGate = evaluatePolicyGate({
          action: "llm_inference",
          policy,
          dailySpend,
        });
        if (!llmGate.allowed_autonomous) {
          return Response.json(
            {
              error: {
                message: llmGate.reason,
                type: "budget_exceeded_error",
                code: "daily_spend_cap_exceeded",
              },
            },
            { status: 429, headers: CORS_HEADERS }
          );
        }
      }

      const proxyResp = await router.route(prepared.request, "agenta-runner");
      if (meterProj && proxyResp.ok && proxyResp.body) {
        const ct = (proxyResp.headers.get("content-type") || "").toLowerCase();
        const [clientStream, tapStream] = proxyResp.body.tee();
        void (async () => {
          try {
            const rawText = await new Response(tapStream).text();
            let usage = null;
            if (ct.includes("application/json")) {
              usage = extractLlmUsageFromPayload(JSON.parse(rawText));
            } else if (ct.includes("text/event-stream")) {
              const lines = rawText.split("\n");
              for (let i = lines.length - 1; i >= 0; i--) {
                const line = lines[i].trim();
                if (!line.startsWith("data:") || line === "data: [DONE]") continue;
                try {
                  const parsed = JSON.parse(line.slice(5).trim());
                  const found = extractLlmUsageFromPayload(parsed);
                  if (found) {
                    usage = found;
                    break;
                  }
                } catch {}
              }
            }
            if (usage && isBillableUserApiKey) {
              const costUsd = estimateLlmCostUsd(
                usage.model,
                usage.promptTokens,
                usage.completionTokens,
                {
                  cacheReadTokens: usage.cacheReadTokens,
                  cacheWriteTokens: usage.cacheWriteTokens,
                }
              );
              if (costUsd > 0) {
                await companyService.recordCompanySpend(meterProj.path, meterProj.name, {
                  agentId: meterAgentId,
                  category: "llm",
                  amountUsd: costUsd,
                  tokens: usage.totalTokens,
                  detail: `llm-proxy:${usage.model}`,
                });
              }
            }
          } catch {}
        })();
        return new Response(clientStream, {
          status: proxyResp.status,
          headers: proxyResp.headers,
        });
      }
      return proxyResp;
    } catch (err) {
      return Response.json(
        {
          error: {
            message: err instanceof Error ? err.message : String(err),
            type: "server_error",
          },
        },
        { status: 500, headers: CORS_HEADERS }
      );
    }
  }

  return null;
}
