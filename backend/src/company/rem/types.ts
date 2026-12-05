export type SourceName =
  | "website"
  | "tracking"
  | "seo"
  | "wayback"
  | "appstore"
  | "meta_ads"
  | "google_ads"
  | "linkedin_ads"
  | "reddit_ads"
  | "tiktok"
  | "instagram"
  | "youtube"
  | "x"
  | "linkedin"
  | "threads"
  | "founders"
  | "reddit"
  | "hackernews"
  | "producthunt"
  | "wikidata"
  | "apple_ads";

export type Channel =
  | "paid_meta"
  | "paid_google"
  | "paid_linkedin"
  | "paid_reddit"
  | "paid_tiktok"
  | "paid_apple"
  | "organic_tiktok"
  | "organic_instagram"
  | "organic_youtube"
  | "organic_x"
  | "organic_linkedin"
  | "seo"
  | "geo"
  | "founder_led"
  | "reddit_marketing"
  | "community"
  | "launches"
  | "app_store"
  | "lifecycle"
  | "affiliate"
  | "sales_led";

export const CHANNELS: readonly Channel[] = [
  "paid_meta",
  "paid_google",
  "paid_linkedin",
  "paid_reddit",
  "paid_tiktok",
  "paid_apple",
  "organic_tiktok",
  "organic_instagram",
  "organic_youtube",
  "organic_x",
  "organic_linkedin",
  "seo",
  "geo",
  "founder_led",
  "reddit_marketing",
  "community",
  "launches",
  "app_store",
  "lifecycle",
  "affiliate",
  "sales_led",
];

export type Area =
  | "website"
  | "seo"
  | "history"
  | "apps"
  | "paid"
  | "social"
  | "founders"
  | "community";

export const AREAS: readonly Area[] = [
  "website",
  "seo",
  "history",
  "apps",
  "paid",
  "social",
  "founders",
  "community",
];

export interface Evidence {
  id: string;
  source: SourceName;
  kind: "observation" | "derivation";
  title: string;
  url?: string;
  observedAt: string;
  data: unknown;
}

export interface Unknown {
  channel: Channel | string;
  reason: string;
  manualCheck?: string;
}

export interface SourceRun {
  source: string;
  status: "ok" | "skipped" | "error";
  reason?: string;
  ms: number;
}

export class EvidenceStore {
  readonly items: Evidence[] = [];
  readonly unknowns: Unknown[] = [];
  readonly runs: SourceRun[] = [];
  private seq = 0;

  add(e: Omit<Evidence, "id" | "observedAt">): Evidence {
    const item: Evidence = {
      id: `E${++this.seq}`,
      observedAt: new Date().toISOString(),
      ...e,
    };
    this.items.push(item);
    return item;
  }

  unknown(u: Unknown): void {
    if (!this.unknowns.some((x) => x.channel === u.channel && x.reason === u.reason)) {
      this.unknowns.push(u);
    }
  }

  bySource(source: SourceName): Evidence[] {
    return this.items.filter((e) => e.source === source);
  }

  find(source: SourceName, titlePrefix: string): Evidence | undefined {
    return this.items.find((e) => e.source === source && e.title.startsWith(titlePrefix));
  }
}

export type ContentPlatform =
  | "meta_ads"
  | "google_ads"
  | "linkedin_ads"
  | "apple_ads"
  | "tiktok"
  | "instagram"
  | "youtube"
  | "x"
  | "linkedin"
  | "reddit";

export interface ContentItem {
  id: string;
  platform: ContentPlatform;
  kind: "ad" | "video" | "post" | "thread" | "comment";
  url: string;
  title?: string;
  text?: string;
  thumb?: string;
  video?: string;
  author?: string;
  date?: string;
  status?: "active" | "inactive";
  metrics?: {
    views?: number;
    likes?: number;
    comments?: number;
    shares?: number;
    score?: number;
    runningDays?: number;
    variants?: number;
  };
  tags?: string[];
  evidence?: string;
}

export interface Target {
  input: string;
  kind: "website" | "app_store" | "play_store";
  url?: string;
  domain?: string;
  aliases?: string[];
  brand?: string;
  appleId?: string;
  playId?: string;
}

export interface SocialHandles {
  tiktok?: string;
  instagram?: string;
  youtube?: string;
  x?: string;
  linkedin?: string;
  facebook?: string;
  threads?: string;
  reddit?: string;
  discord?: string;
  github?: string;
  producthunt?: string;
}

export interface LogoCandidate {
  url: string;
  source:
    | "apple-touch-icon"
    | "icon"
    | "jsonld"
    | "og-image"
    | "linkedin"
    | "appstore"
    | "wikidata"
    | "instagram"
    | "favicon";
  size?: number;
}

export type FounderHintSource =
  | "wikidata"
  | "jsonld"
  | "linkedin_search"
  | "google_snippet"
  | "website_text"
  | "site_link"
  | "appstore_seller";

export interface FounderHint {
  name: string;
  role?: string;
  linkedin?: string;
  x?: string;
  photo?: string;
  source: FounderHintSource;
}

export interface Founder {
  name: string;
  role?: string;
  confidence: "high" | "medium" | "low";
  score: number;
  sources: FounderHintSource[];
  linkedin?: string;
  linkedinFollowers?: number;
  headline?: string;
  x?: {
    handle: string;
    followers?: number;
    bio?: string;
  };
  photo?: string;
  recentPosts?: Array<{
    platform: "x" | "linkedin";
    text: string;
    url?: string;
    date?: string;
    likes?: number;
    views?: number;
  }>;
}

export interface Discovered {
  brandName?: string;
  socials: SocialHandles;
  people: string[];
  appStoreIds: string[];
  playIds: string[];
  logos: LogoCandidate[];
  founderHints: FounderHint[];
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type ChannelStatus = "active" | "likely" | "dormant" | "none" | "unknown";

export interface ChannelScore {
  channel: Channel;
  status: ChannelStatus;
  strength: 0 | 1 | 2 | 3;
  signal: string;
  evidence: string[];
}

export interface EvidenceBundle {
  runId: string;
  tool: { name: "crbn-rem"; version: string };
  target: Target;
  generatedAt: string;
  brand: string;
  discovered: Discovered;
  scorecard: ChannelScore[];
  engines: ChannelScore[];
  evidence: Evidence[];
  unknowns: Unknown[];
  sources: SourceRun[];
  credits: {
    scrapecreators: number | null;
    keySource: "vault" | "platform" | "none";
  };
  content: ContentItem[];
  identity: {
    logo?: string;
    logos: LogoCandidate[];
    founders: Founder[];
  };
}

export function brandFromDomain(domain: string): string {
  const parts = domain.replace(/^www\./, "").split(".");
  const secondLevel =
    parts.length > 2 && /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]!);
  const label = parts[parts.length - (secondLevel ? 3 : 2)] ?? parts[0]!;
  const name =
    label
      .replace(/^(get|try|use|join)(?=[a-z]{3,})/, "")
      .replace(/(?<=[a-z]{3,})(app|hq)$/, "") || label;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function parseTarget(input: string): Target {
  const raw = input.trim();
  if (!raw) {
    throw new Error("Target URL or domain is required.");
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    throw new Error(`Not a valid URL or domain: ${input}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol '${u.protocol}' in ${input}`);
  }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();

  if (host === "apps.apple.com" || host === "itunes.apple.com") {
    const id = u.pathname.match(/id(\d{6,})/)?.[1];
    if (!id) throw new Error(`Could not find an App Store id in ${input}`);
    return { input: raw, kind: "app_store", appleId: id };
  }
  if (host === "play.google.com") {
    const id = u.searchParams.get("id");
    if (!id) throw new Error(`Could not find a Play Store package id in ${input}`);
    return { input: raw, kind: "play_store", playId: id };
  }
  if (!host.includes(".")) {
    throw new Error(`Not a public domain: ${input}`);
  }
  return {
    input: raw,
    kind: "website",
    url: `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}`,
    domain: host,
    brand: brandFromDomain(host),
  };
}

export function sameSite(a: string, b: string): boolean {
  const hostOf = (s: string) => {
    try {
      return new URL(/^https?:/i.test(s) ? s : `https://${s}`).hostname
        .replace(/^www\./, "")
        .toLowerCase();
    } catch {
      return s.toLowerCase();
    }
  };
  const x = hostOf(a);
  const y = hostOf(b);
  return Boolean(x && y && (x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`)));
}
