import { sanitizeUntrustedInline } from "./http";
import { isObjectRecord, type LogoCandidate, type SocialHandles } from "./types";

export interface PageFacts {
  title: string;
  description: string;
  siteName?: string;
  h1: string[];
  h2: string[];
  ctas: string[];
  links: string[];
  scripts: string[];
  jsonLdTypes: string[];
  sameAs: string[];
  rating?: { value: number; count: number };
  lang?: string;
  wordCount: number;
  logos: LogoCandidate[];
  jsonLdFounders: Array<{ name: string; role?: string; url?: string }>;
}

export interface PricingSignals {
  prices: string[];
  freePlan: boolean;
  freeTrial: boolean;
  trialDays?: number;
  moneyBack: boolean;
  contactSales: boolean;
  perSeat: boolean;
  annualDiscount: boolean;
  lifetimeDeal: boolean;
  usageBased: boolean;
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
  "&ndash;": "–",
};

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp|mdash|ndash);/gi, (m) => {
      const lower = m.toLowerCase();
      return HTML_ENTITIES[lower] ?? m;
    })
    .replace(/&#(\d{1,6});/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

export function collapseRepeats(t: string): string {
  for (let k = 4; k >= 2; k--) {
    if (t.length % k !== 0) continue;
    const p = t.slice(0, t.length / k);
    if (p.length >= 8 && p.repeat(k) === t) return p;
  }
  return t;
}
const CTA_TEXT =
  /^(get started|start|try|sign up|signup|join|book|request|schedule|talk to|contact sales|download|get the app|get .{0,20}free|start .{0,20}free|try .{0,20}free|claim|buy|subscribe|install|add to|create .{0,15}account|see (a )?demo|watch (the )?demo|apply)/i;

function walkJsonLd(
  node: unknown,
  visit: (n: Record<string, unknown>) => void,
  depth = 0
): void {
  if (!node || typeof node !== "object" || depth > 6) return;
  if (Array.isArray(node)) {
    for (const item of node) walkJsonLd(item, visit, depth + 1);
    return;
  }
  if (isObjectRecord(node)) {
    visit(node);
    for (const val of Object.values(node)) {
      if (val && typeof val === "object") walkJsonLd(val, visit, depth + 1);
    }
  }
}

function resolveAbsUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    return new URL(raw.trim(), baseUrl).toString();
  } catch {
    return null;
  }
}

export function visibleText(html: string): string {
  const withoutBlocks = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const stripped = withoutBlocks.replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(stripped).replace(/\s+/g, " ").trim();
}

/**
 * Detects when static `fetch()` returned an unrendered client-side SPA shell
 * (e.g. `<div id="root"></div>` + `<script type="module" src="...">`) so `collectWebsite`
 * can fall back to Playwright rendered DOM extraction.
 */
export function isLikelyEmptySpaHtml(html: string, facts?: PageFacts): boolean {
  const computed = facts;
  const wordCount = computed ? computed.wordCount : visibleText(html).split(/\s+/).filter(Boolean).length;
  const h1Count = computed ? computed.h1.length : 0;
  if (wordCount >= 25 || h1Count > 0) return false;
  const hasSpaMountRoot = /<div[^>]+id=["'](?:root|app|__next|__nuxt|main)["'][^>]*>\s*<\/div>/i.test(
    html
  );
  const hasBundleScript = /<script[^>]+src=["'][^"']+["']/i.test(html);
  return hasSpaMountRoot && hasBundleScript;
}

export function pageFacts(html: string, baseUrl: string): PageFacts {
  let titleBuf = "";
  let metaDescription = "";
  let ogDescription = "";
  let siteName = "";
  let ogImage = "";
  let htmlLang: string | undefined;

  const h1List: string[] = [];
  const h2List: string[] = [];
  const ctas = new Set<string>();
  const links: string[] = [];
  const scripts: string[] = [];
  const logos: LogoCandidate[] = [];
  const jsonLdBlocks: string[] = [];

  let activeH1 = "";
  let inH1 = false;
  let activeH2 = "";
  let inH2 = false;
  let activeCta = "";
  let activeCtaAttr = "";
  let inCtaCandidate = false;
  let activeJsonLd = "";
  let inJsonLd = false;

  const normalizeText = (raw: string) =>
    collapseRepeats(decodeHtmlEntities(raw).replace(/\s+/g, " ").trim());

  const rewriter = new HTMLRewriter()
    .on("html", {
      element(el) {
        const lang = el.getAttribute("lang")?.trim();
        if (lang) htmlLang = lang;
      },
    })
    .on("title", {
      text(chunk) {
        titleBuf += chunk.text;
      },
    })
    .on("meta", {
      element(el) {
        const name = (el.getAttribute("name") || "").toLowerCase().trim();
        const prop = (el.getAttribute("property") || "").toLowerCase().trim();
        const content = decodeHtmlEntities(el.getAttribute("content") || "").trim();
        if (!content) return;
        if (name === "description" && !metaDescription) metaDescription = content;
        if (prop === "og:description" && !ogDescription) ogDescription = content;
        if (prop === "og:site_name" && !siteName) siteName = sanitizeUntrustedInline(content, 80);
        if (prop === "og:image" && !ogImage) ogImage = content;
      },
    })
    .on("link[rel][href]", {
      element(el) {
        const rel = (el.getAttribute("rel") || "").toLowerCase();
        if (!/\bicon\b|apple-touch-icon/.test(rel) || /mask-icon/.test(rel)) return;
        const abs = resolveAbsUrl(el.getAttribute("href"), baseUrl);
        if (!abs) return;
        const rawSizes = el.getAttribute("sizes") || "";
        const size =
          Number(rawSizes.split(/x/i)[0]) ||
          (/\.svg(\?|$)/i.test(abs) ? 512 : rel.includes("apple") ? 180 : 32);
        logos.push({
          url: abs,
          source: rel.includes("apple-touch-icon") ? "apple-touch-icon" : "icon",
          size,
        });
      },
    })
    .on("script", {
      element(el) {
        const src = el.getAttribute("src")?.trim();
        if (src) scripts.push(src);
        const type = (el.getAttribute("type") || "").toLowerCase().trim();
        if (type === "application/ld+json") {
          inJsonLd = true;
          activeJsonLd = "";
          el.onEndTag(() => {
            if (activeJsonLd.trim()) jsonLdBlocks.push(activeJsonLd);
            inJsonLd = false;
            activeJsonLd = "";
          });
        }
      },
      text(chunk) {
        if (inJsonLd) activeJsonLd += chunk.text;
      },
    })
    .on("h1", {
      element(el) {
        inH1 = true;
        activeH1 = "";
        el.onEndTag(() => {
          const cleaned = normalizeText(activeH1);
          if (cleaned && h1List.length < 3) h1List.push(cleaned);
          inH1 = false;
          activeH1 = "";
        });
      },
      text(chunk) {
        if (inH1) activeH1 += chunk.text;
      },
    })
    .on("h2", {
      element(el) {
        inH2 = true;
        activeH2 = "";
        el.onEndTag(() => {
          const cleaned = normalizeText(activeH2);
          if (cleaned && h2List.length < 10) h2List.push(cleaned);
          inH2 = false;
          activeH2 = "";
        });
      },
      text(chunk) {
        if (inH2) activeH2 += chunk.text;
      },
    })
    .on("a, button", {
      element(el) {
        if (el.tagName === "a") {
          const href = el.getAttribute("href");
          if (href && !href.startsWith("#") && !/^javascript:/i.test(href)) {
            const abs = resolveAbsUrl(href, baseUrl);
            if (abs) links.push(abs);
          }
        }
        inCtaCandidate = true;
        activeCta = "";
        activeCtaAttr = `${el.getAttribute("class") || ""} ${el.getAttribute("role") || ""}`;
        el.onEndTag(() => {
          if (ctas.size < 15) {
            const t = normalizeText(activeCta);
            if (
              t.length >= 3 &&
              t.length <= 40 &&
              (CTA_TEXT.test(t) || /\b(btn|button|cta)\b/i.test(activeCtaAttr))
            ) {
              ctas.add(t);
            }
          }
          inCtaCandidate = false;
          activeCta = "";
          activeCtaAttr = "";
        });
      },
      text(chunk) {
        if (inCtaCandidate) activeCta += chunk.text;
      },
    });

  // Execute synchronous stream pass over HTML string
  rewriter.transform(html);

  const jsonLdTypes = new Set<string>();
  const sameAs = new Set<string>();
  const jsonLdFounders: PageFacts["jsonLdFounders"] = [];
  let rating: PageFacts["rating"];

  const recordFounder = (p: unknown, fallbackRole?: string) => {
    if (typeof p === "string") {
      const trimmed = p.trim();
      if (looksLikeName(trimmed)) jsonLdFounders.push({ name: trimmed, role: fallbackRole });
      return;
    }
    if (!isObjectRecord(p)) return;
    const rawName = typeof p.name === "string" ? p.name.trim() : "";
    const role =
      (typeof p.jobTitle === "string" && p.jobTitle.trim() ? p.jobTitle.trim() : undefined) ??
      fallbackRole;
    const url = typeof p.url === "string" ? p.url.trim() : undefined;
    if (rawName && looksLikeName(rawName)) {
      jsonLdFounders.push({
        name: rawName,
        ...(role ? { role } : {}),
        ...(url ? { url } : {}),
      });
    }
  };

  for (const rawBlock of jsonLdBlocks) {
    try {
      const parsed = JSON.parse(decodeHtmlEntities(rawBlock));
      walkJsonLd(parsed, (node) => {
        const rawType = node["@type"];
        const typeArr = Array.isArray(rawType) ? rawType : [rawType];
        for (const t of typeArr) {
          if (typeof t === "string") jsonLdTypes.add(t);
        }
        const rawSameAs = node.sameAs;
        const sameAsArr = Array.isArray(rawSameAs) ? rawSameAs : [rawSameAs];
        for (const s of sameAsArr) {
          if (typeof s === "string") sameAs.add(s);
        }
        if (/Organization|Corporation|Brand|SoftwareApplication|WebSite/.test(String(rawType))) {
          const rawLogo = node.logo;
          const logoUrl = isObjectRecord(rawLogo)
            ? resolveAbsUrl(rawLogo.url ?? rawLogo.contentUrl, baseUrl)
            : resolveAbsUrl(rawLogo, baseUrl);
          if (logoUrl) logos.push({ url: logoUrl, source: "jsonld" });
        }
        const foundersList = Array.isArray(node.founder)
          ? node.founder
          : node.founder
          ? [node.founder]
          : [];
        for (const f of foundersList) {
          recordFounder(f, "Founder");
        }
        const staffList = [
          ...(Array.isArray(node.employee) ? node.employee : node.employee ? [node.employee] : []),
          ...(Array.isArray(node.member) ? node.member : node.member ? [node.member] : []),
        ];
        for (const member of staffList) {
          if (isObjectRecord(member)) {
            const jt = String(member.jobTitle ?? "");
            if (
              /founder|ceo|owner|president|partner|director|principal|dentist|doctor|physician|dds|dmd|md/i.test(
                jt
              ) ||
              /^Dr\.\s/i.test(String(member.name ?? ""))
            ) {
              recordFounder(member, jt || "Principal");
            }
          }
        }
        const typeStr = typeArr.map((x) => String(x ?? "")).join(" ");
        if (
          /\b(?:Person|Dentist|Physician|Attorney)\b/i.test(typeStr) &&
          (/founder|ceo|owner|partner|director|dentist|doctor|physician|dds|dmd|md/i.test(
            String(node.jobTitle ?? "")
          ) ||
            /\b(?:Dentist|Physician|Attorney)\b/i.test(typeStr) ||
            /^Dr\.\s/i.test(String(node.name ?? "")))
        ) {
          const defaultRole = /\bDentist\b/i.test(typeStr)
            ? "Dentist"
            : /\bPhysician\b/i.test(typeStr)
            ? "Physician"
            : undefined;
          recordFounder(node, defaultRole);
        }
        if (isObjectRecord(node.aggregateRating) && !rating) {
          const val = Number(node.aggregateRating.ratingValue);
          const cnt = Number(
            node.aggregateRating.ratingCount ?? node.aggregateRating.reviewCount
          );
          if (Number.isFinite(val) && Number.isFinite(cnt)) {
            rating = { value: val, count: cnt };
          }
        }
      });
    } catch {
      // Malformed JSON-LD blocks are common on public pages
    }
  }

  const resolvedOg = resolveAbsUrl(ogImage, baseUrl);
  if (resolvedOg) logos.push({ url: resolvedOg, source: "og-image" });

  const bodyWords = visibleText(html).split(/\s+/).filter(Boolean).length;

  return {
    title: sanitizeUntrustedInline(normalizeText(titleBuf), 200),
    description: sanitizeUntrustedInline(metaDescription || ogDescription, 400),
    ...(siteName ? { siteName } : {}),
    h1: h1List.map((h) => sanitizeUntrustedInline(h, 200)),
    h2: h2List.map((h) => sanitizeUntrustedInline(h, 200)),
    ctas: [...ctas].map((c) => sanitizeUntrustedInline(c, 80)),
    links: [...new Set(links)],
    scripts,
    jsonLdTypes: [...jsonLdTypes],
    sameAs: [...sameAs],
    ...(rating ? { rating } : {}),
    ...(htmlLang ? { lang: htmlLang } : {}),
    wordCount: bodyWords,
    logos,
    jsonLdFounders,
  };
}

const SOCIAL_RULES: ReadonlyArray<[keyof SocialHandles, RegExp]> = [
  ["tiktok", /tiktok\.com\/@([A-Za-z0-9._]{2,30})/i],
  ["instagram", /instagram\.com\/(?!p\/|reel\/|explore\/|accounts\/)([A-Za-z0-9._]{2,30})/i],
  ["youtube", /youtube\.com\/(@[A-Za-z0-9._-]{2,40}|channel\/[A-Za-z0-9_-]{10,}|c\/[A-Za-z0-9._-]{2,40}|user\/[A-Za-z0-9._-]{2,40})/i],
  ["x", /(?:twitter|x)\.com\/(?!intent\/|share|home|search|i\/)([A-Za-z0-9_]{2,15})(?:[/?#]|$)/i],
  ["linkedin", /linkedin\.com\/company\/([A-Za-z0-9._%-]{2,80})/i],
  ["facebook", /facebook\.com\/(?!sharer|share|dialog|plugins|tr\b)([A-Za-z0-9.]{2,60})/i],
  ["threads", /threads\.(?:net|com)\/@([A-Za-z0-9._]{2,30})/i],
  ["reddit", /reddit\.com\/r\/([A-Za-z0-9_]{2,30})/i],
  ["discord", /(discord\.gg\/[A-Za-z0-9]+|discord\.com\/invite\/[A-Za-z0-9]+)/i],
  ["github", /github\.com\/([A-Za-z0-9-]{2,40})(?:[/?#]|$)/i],
  ["producthunt", /producthunt\.com\/(?:products|posts)\/([A-Za-z0-9-]{2,80})/i],
];

export function extractSocials(links: string[]): SocialHandles {
  const out: SocialHandles = {};
  for (const link of links) {
    for (const [platform, re] of SOCIAL_RULES) {
      if (out[platform]) continue;
      const m = link.match(re);
      if (m?.[1]) {
        out[platform] = decodeURIComponent(m[1]).replace(/\/$/, "");
      }
    }
  }
  return out;
}

export function extractPeople(links: string[]): string[] {
  const out = new Set<string>();
  for (const l of links) {
    const m = l.match(/linkedin\.com\/in\/([A-Za-z0-9_%-]{2,100})/i);
    if (m?.[1]) out.add(`https://www.linkedin.com/in/${m[1].replace(/\/$/, "")}`);
  }
  return [...out].slice(0, 10);
}

export function extractAppIds(links: string[]): { apple: string[]; play: string[] } {
  const apple = new Set<string>();
  const play = new Set<string>();
  for (const l of links) {
    const a = l.match(/apps\.apple\.com\/.*\/id(\d{6,})/i);
    if (a?.[1]) apple.add(a[1]);
    const p = l.match(/play\.google\.com\/store\/apps\/details\?id=([A-Za-z0-9._]+)/i);
    if (p?.[1]) play.add(p[1]);
  }
  return { apple: [...apple], play: [...play] };
}

export function extractUtms(
  links: string[]
): Array<{ url: string; source?: string; medium?: string; campaign?: string }> {
  const out: Array<{ url: string; source?: string; medium?: string; campaign?: string }> = [];
  for (const l of links) {
    try {
      const u = new URL(l);
      const keys = [...u.searchParams.keys()];
      if (!keys.some((k) => k.startsWith("utm_") || k === "ref" || k === "via")) continue;
      const source =
        u.searchParams.get("utm_source") ??
        u.searchParams.get("ref") ??
        u.searchParams.get("via") ??
        undefined;
      const medium = u.searchParams.get("utm_medium") ?? undefined;
      const campaign = u.searchParams.get("utm_campaign") ?? undefined;
      out.push({
        url: `${u.origin}${u.pathname}`,
        ...(source ? { source } : {}),
        ...(medium ? { medium } : {}),
        ...(campaign ? { campaign } : {}),
      });
    } catch {
      // ignore invalid URLs
    }
  }
  return out.slice(0, 20);
}

const KEY_PAGES: ReadonlyArray<[string, RegExp]> = [
  ["pricing", /\/(pricing|plans|price|upgrade)(\/|$)/i],
  ["about", /\/(about|about-us|company|team|our-story|founders?)(\/|$)/i],
  ["affiliate", /\/(affiliates?|partners?|referral|refer|ambassadors?|creators?-program|partner-program)(\/|$)/i],
  ["customers", /\/(customers|case-studies|stories|testimonials|wall-of-love|love)(\/|$)/i],
  ["blog", /\/(blog|articles|resources|insights|news)(\/|$)/i],
  ["careers", /\/(careers|jobs|hiring)(\/|$)/i],
  ["changelog", /\/(changelog|releases|whats-new|updates)(\/|$)/i],
  ["compare", /\/(vs|compare|alternatives?|comparison)(\/|-|$)/i],
  ["integrations", /\/(integrations|apps|marketplace)(\/|$)/i],
  ["templates", /\/(templates|gallery|examples|showcase)(\/|$)/i],
  ["demo", /\/(demo|book-a-demo|contact-sales|talk-to-sales|get-a-demo)(\/|$)/i],
];

export function pickKeyPages(home: string, links: string[]): Record<string, string> {
  const base = new URL(home);
  const host = base.hostname.replace(/^www\./, "").toLowerCase();
  const out: Record<string, string> = {};
  for (const raw of links) {
    let u: URL;
    try {
      u = new URL(raw, base);
    } catch {
      continue;
    }
    const candHost = u.hostname.replace(/^www\./, "").toLowerCase();
    if (candHost !== host && !candHost.endsWith(`.${host}`)) continue;
    for (const [kind, re] of KEY_PAGES) {
      if (out[kind] || !re.test(`${u.pathname}/`)) continue;
      out[kind] = `${u.origin}${u.pathname}`;
    }
  }
  return out;
}

export function pricingSignals(text: string): PricingSignals {
  const t = text.replace(/\s+/g, " ");
  const prices = [
    ...new Set(
      [
        ...t.matchAll(
          /(?:[$€£]\s?\d{1,4}(?:[.,]\d{2})?)(?:\s?\/\s?(?:mo|month|yr|year|user|seat|week))?/gi
        ),
      ].map((m) => m[0].trim())
    ),
  ].slice(0, 12);
  const trial = t.match(/(\d{1,2})[- ]day (?:free )?trial/i);
  return {
    prices,
    freePlan: /\bfree (?:plan|forever|tier)\b|\$0\b/i.test(t),
    freeTrial: /free trial|try (?:it )?free|start free/i.test(t),
    ...(trial?.[1] ? { trialDays: Number(trial[1]) } : {}),
    moneyBack: /money[- ]back|refund guarantee/i.test(t),
    contactSales:
      /contact sales|talk to sales|book a demo|get a demo|request a demo|enterprise/i.test(t),
    perSeat: /per (?:user|seat|member)|\/\s?(?:user|seat)/i.test(t),
    annualDiscount:
      /billed annually|save \d{1,2}%|annual(?:ly)? .{0,20}(?:save|off|discount)/i.test(t),
    lifetimeDeal: /lifetime (?:deal|access|plan)|one[- ]time payment|pay once/i.test(t),
    usageBased:
      /pay as you go|usage[- ]based|per (?:credit|request|minute|token|call)|credits/i.test(t),
  };
}

const NOT_NAME_WORDS: Record<string, true> = {
  the: true, our: true, meet: true, about: true, team: true, founder: true, founders: true,
  cofounder: true, "co-founder": true, ceo: true, cto: true, coo: true, cmo: true, chief: true,
  officer: true, head: true, of: true, and: true, inc: true, llc: true, ltd: true, gmbh: true,
  app: true, apps: true, ai: true, labs: true, studio: true, studios: true, company: true,
  product: true, products: true, technologies: true, technology: true, software: true,
  group: true, partners: true, capital: true, ventures: true, we: true, us: true, you: true,
  my: true, your: true, his: true, her: true, their: true, read: true, more: true, learn: true,
  join: true, contact: true, today: true, new: true, free: true, pro: true, teen: true,
  young: true, solo: true, serial: true, former: true, technical: true, early: true,
  original: true, january: true, february: true, march: true, april: true, may: true,
  june: true, july: true, august: true, september: true, october: true, november: true,
  december: true,
};

export function looksLikeName(s: string, brand = ""): boolean {
  const t = s.trim();
  if (t.length < 5 || t.length > 40 || /\d|@|\//.test(t)) return false;
  const words = t.split(/\s+/);
  if (words.length < 2 || words.length > 4) return false;
  if (
    !words.every((w) =>
      /^[A-ZÀ-Ý][a-zà-ÿ'’.-]+$|^[A-Z]\.$|^(?:van|de|von|der|da|di|le|la|bin|al)$/.test(w)
    )
  ) {
    return false;
  }
  if (
    words.some(
      (w) =>
        /['’]s$/i.test(w) ||
        (w.replace(/[^A-Za-zÀ-ÿ]/g, "").length < 2 && !/^[A-Z]\.$/.test(w))
    )
  ) {
    return false;
  }
  if (
    words.some((w) =>
      Object.hasOwn(NOT_NAME_WORDS, w.toLowerCase().replace(/[.’']/g, ""))
    )
  ) {
    return false;
  }
  const b = brand.toLowerCase().replace(/[^a-z0-9]/g, "");
  return !b || !t.toLowerCase().replace(/[^a-z0-9]/g, "").includes(b);
}

const NAME_PART = "(?<![A-Za-zÀ-ÿ0-9])[A-ZÀ-Ý][a-zà-ÿ'’-]+(?: (?:[A-Z]\\.|[A-ZÀ-Ý][a-zà-ÿ'’-]+)){1,2}";
const ROLE_PART =
  "(?:[Cc]o-?[Ff]ounder|[Ff]ounder|CEO|CTO|Chief Executive Officer)(?:\\s*(?:&|and|,|/)\\s*(?:CEO|CTO|COO|CPO|President|Chief [A-Z][a-z]+ Officer))?";

export function extractFounderNames(
  text: string,
  brand = ""
): Array<{ name: string; role?: string }> {
  const out = new Map<string, { name: string; role?: string }>();
  const add = (name: string, role?: string) => {
    const n = name.trim().replace(/[’']s$/, "");
    if (looksLikeName(n, brand) && !out.has(n.toLowerCase())) {
      out.set(n.toLowerCase(), { name: n, ...(role?.trim() ? { role: role.trim() } : {}) });
    }
  };
  const t = text.replace(/\s+/g, " ");
  for (const m of t.matchAll(
    new RegExp(
      `(?:[Ff]ounded|[Ss]tarted|[Cc]reated|[Bb]uilt) (?:in \\d{4} )?by ((?:${NAME_PART})(?:(?:, | and | & |, and )(?:${NAME_PART}))*)`,
      "g"
    )
  )) {
    for (const n of m[1]!.split(/, and |, | and | & /)) add(n, "Founder");
  }
  for (const m of t.matchAll(
    new RegExp(`(${NAME_PART}),? (?:[-–—|·(] ?)?(?:the |our |is the |is our )?(${ROLE_PART})`, "g")
  )) {
    add(m[1]!, m[2]);
  }
  for (const m of t.matchAll(
    new RegExp(
      `(${ROLE_PART})(?: of [A-Z][\\w.]*(?: [A-Z][\\w.]*)?)?(?:,|:| -| –| —)? (${NAME_PART})`,
      "g"
    )
  )) {
    add(m[2]!, m[1]);
  }
  return [...out.values()].slice(0, 8);
}
