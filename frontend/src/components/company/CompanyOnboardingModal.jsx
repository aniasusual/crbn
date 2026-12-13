import { useState, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { API_BASE_URL } from '../../config';
import { getAgentaSessionHeaders } from '../../lib/agenta-session';
import { DepartmentSquircleIcon } from './DepartmentDock';
import './CompanyOnboardingModal.css';

const NORTH_STAR_OPTIONS = [
  {
    id: 'first_users',
    label: 'First 10–20 real users & feedback',
    desc: 'Get real people trying it and talking to me',
  },
  {
    id: 'first_revenue',
    label: 'First paying customers',
    desc: 'Turn usage into our first $1 to $1k in revenue',
  },
  {
    id: 'breakout_launch',
    label: 'Breakout public launch',
    desc: 'Make noise across communities, social, and demos',
  },
  {
    id: 'sales_pipeline',
    label: 'Repeatable leads & sales pipeline',
    desc: 'Book qualified buyer conversations every week',
  },
  {
    id: 'conversion_retention',
    label: 'Higher conversion & retention',
    desc: 'Turn existing visitors into active, retained users',
  },
];

const AUDIENCE_OPTIONS = [
  {
    id: 'b2b',
    label: 'Businesses & teams',
    desc: 'B2B software or team workflows',
  },
  {
    id: 'developers',
    label: 'Developers & technical',
    desc: 'APIs, dev tools, or open source',
  },
  {
    id: 'consumers',
    label: 'Consumers & everyday',
    desc: 'Personal, lifestyle, or mobile apps',
  },
  {
    id: 'creators',
    label: 'Creators & agencies',
    desc: 'Solo pros, studios, or merchants',
  },
];

const WEDGE_OPTIONS = [
  { id: 'simpler', label: 'Faster & simpler' },
  { id: 'affordable', label: 'More affordable' },
  { id: 'niche', label: 'Built for a specific niche' },
  { id: 'ai_native', label: 'Does the work automatically' },
  { id: 'craft', label: 'Better craft & UX' },
  { id: 'privacy_oss', label: 'Privacy / open source' },
];

const VOICE_OPTIONS = [
  {
    id: 'founder_raw',
    label: 'Raw founder / build-in-public',
    desc: 'First-person notes, real screenshots, zero corporate polish',
  },
  {
    id: 'technical_proof',
    label: 'Sharp, technical & proof-led',
    desc: 'Show code, diffs, benchmarks, and concrete mechanics',
  },
  {
    id: 'warm_community',
    label: 'Warm, helpful & community-first',
    desc: 'Teach, answer real questions, never pushy or salesy',
  },
  {
    id: 'bold_commercial',
    label: 'Direct, bold & commercial',
    desc: 'Clear ROI, strong positioning, confident calls-to-action',
  },
];

const STAGE_OPTIONS = [
  { id: 'mvp', label: 'Shaping MVP' },
  { id: 'launch', label: 'Ready to launch' },
  { id: 'live', label: 'Live with users' },
  { id: 'scaling', label: 'Growing revenue' },
];

const MONETIZATION_OPTIONS = [
  { id: 'freemium', label: 'Freemium / trial' },
  { id: 'subscription', label: 'Paid subscription' },
  { id: 'usage_or_once', label: 'Usage / one-time' },
  { id: 'sales_led', label: 'Sales-led' },
  { id: 'free', label: 'Free for now' },
];

const GUARDRAIL_OPTIONS = [
  {
    id: 'organic_only',
    label: 'Organic only ($0 ad spend)',
    ruleText: 'Organic channels only ($0 paid ad spend)',
  },
  {
    id: 'no_cold_outbound',
    label: 'No cold DMs or cold email',
    ruleText: 'Never send or stage unsolicited cold DMs or cold outbound emails',
  },
  {
    id: 'approval_required',
    label: 'Ask before any external post',
    ruleText: 'Require Founder approval before any external publication or outreach',
  },
];

const PRIORITY_OPTIONS = [
  {
    id: 'market_research',
    label: 'Competitor & buyer community research',
    deptTag: 'Product',
    promptTask:
      'Research real competitors, buyer communities, and wedge positioning grounded in our codebase (`@Product`).',
  },
  {
    id: 'conversion_audit',
    label: 'Signup, onboarding & conversion audit',
    deptTag: 'Product · Eng',
    promptTask:
      'Audit signup capture, onboarding friction, Open Graph/meta tags, and analytics tracking in source (`@Product` + `@Engineering`).',
  },
  {
    id: 'launch_demo',
    label: 'Launch kit & live-UI demo video',
    deptTag: 'Growth · Creative',
    promptTask:
      'Record a real-UI walkthrough video, branded social cards, and channel-native launch posts matching our chosen voice (`@Growth` + `@Creative` + `@Copywriter`).',
  },
  {
    id: 'seo_geo',
    label: 'SEO & AI search discovery',
    deptTag: 'Growth',
    promptTask:
      'Target high-intent search queries and set up technical SEO and `llms.txt` AI discovery (`@Growth`).',
  },
  {
    id: 'outbound_sales',
    label: 'ICP lead list & outbound outreach',
    deptTag: 'Sales',
    promptTask:
      'Discover verified ICP buyers and draft personalized signal-based outreach for approval (`@Sales`).',
  },
  {
    id: 'finance_legal',
    label: 'Pricing, unit margins & compliance',
    deptTag: 'Finance',
    promptTask:
      'Audit pricing tiers, AI/cloud unit margins, Stripe readiness, Terms, and Privacy disclosures (`@Finance`).',
  },
];

const DEPT_ORIGIN_PRIORITY_ID = {
  product: 'market_research',
  growth: 'launch_demo',
  sales: 'outbound_sales',
  support: 'conversion_audit',
  finance: 'finance_legal',
};

function toggleNonEmptyList(list, id) {
  if (list.includes(id)) {
    return list.length > 1 ? list.filter((item) => item !== id) : list;
  }
  return [...list, id];
}

function computeRecommendedPriorities({
  northStarIds,
  audienceIds,
  monetizationIds,
  stageId,
  guardrailIds,
  originDepartment,
}) {
  const noOutbound = guardrailIds.includes('no_cold_outbound');
  const picks = [];
  const originPick = DEPT_ORIGIN_PRIORITY_ID[originDepartment];
  if (originPick && !(noOutbound && originPick === 'outbound_sales')) {
    picks.push(originPick);
  }

  if (northStarIds.includes('first_users')) {
    picks.push('market_research', stageId === 'mvp' ? 'conversion_audit' : 'launch_demo');
  }
  if (northStarIds.includes('breakout_launch')) {
    picks.push(
      'launch_demo',
      audienceIds.includes('developers') ? 'seo_geo' : 'conversion_audit'
    );
  }
  if (northStarIds.includes('first_revenue')) {
    picks.push('conversion_audit', 'finance_legal');
  }
  if (northStarIds.includes('sales_pipeline')) {
    if (!noOutbound) picks.push('outbound_sales');
    picks.push('market_research');
  }
  if (northStarIds.includes('conversion_retention')) {
    picks.push('conversion_audit', 'seo_geo');
  }

  if (
    !noOutbound &&
    (monetizationIds.includes('sales_led') ||
      (audienceIds.includes('b2b') && stageId === 'scaling')) &&
    !picks.includes('outbound_sales')
  ) {
    picks.unshift('outbound_sales');
  }

  const filtered = picks.filter((id) => !(noOutbound && id === 'outbound_sales'));
  const unique = Array.from(new Set(filtered));
  return unique.length > 0 ? unique.slice(0, 3) : ['market_research'];
}

function buildKickoffPrompt({
  companyName,
  northStarLabels,
  audienceLabels,
  audienceDetail,
  wedgeLabels,
  voiceSummary,
  stageObj,
  monetizationLabels,
  guardrailRules,
  selectedPriorityObjs,
  instructions,
  liveUrl,
}) {
  const audBase = audienceLabels.join(' + ');
  const audText = audienceDetail ? `${audBase} (${audienceDetail})` : audBase;

  const lines = [
    `Company initialized for **${companyName}**.`,
    `- **30-Day North Star**: ${northStarLabels.join(' · ')}`,
    `- **Target audience**: ${audText}`,
    `- **Why we win (wedge)**: ${wedgeLabels.join(' · ')}`,
    `- **Public voice & taste**: ${voiceSummary}`,
    `- **Stage & monetization**: ${stageObj.label} · ${monetizationLabels.join(' + ')}${
      liveUrl ? ` (${liveUrl})` : ''
    }`,
  ];

  if (guardrailRules.length > 0) {
    lines.push(`- **Hard boundaries**: ${guardrailRules.join(' · ')}`);
  }

  if (selectedPriorityObjs.length > 0) {
    lines.push(
      `- **Starting focus**: ${selectedPriorityObjs.map((p) => p.label).join(' · ')}`
    );
  }

  if (instructions) {
    lines.push('', `**Founder notes & instructions**:`, instructions);
  }

  lines.push(
    '',
    'Inspect `company/PRODUCT_TRUTH.json`, our codebase, and recent commits first. Align every output to our 30-day North Star, public voice, and hard boundaries, update `company/dashboards/hq.json`, and delegate our first tasks:'
  );

  for (const p of selectedPriorityObjs) {
    lines.push(`- ${p.promptTask}`);
  }

  return lines.join('\n');
}

const CheckIcon = ({ size = 10 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="3.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const CloseGlyph = () => (
  <svg
    viewBox="0 0 16 16"
    width="11"
    height="11"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    aria-hidden="true"
  >
    <line x1="3.5" y1="3.5" x2="12.5" y2="12.5" />
    <line x1="12.5" y1="3.5" x2="3.5" y2="12.5" />
  </svg>
);

export default function CompanyOnboardingModal({
  isOpen,
  projectName,
  liveUrl = null,
  originDepartment = 'hq',
  onClose,
  onCompanyCreated,
}) {
  const [loadedForProject, setLoadedForProject] = useState(null);
  const [hasProjectContent, setHasProjectContent] = useState(true);
  const [step, setStep] = useState(1);

  const [resolvedCompanyName, setResolvedCompanyName] = useState('');
  const [northStarIds, setNorthStarIds] = useState(['first_users']);
  const [audienceIds, setAudienceIds] = useState(['b2b']);
  const [audienceDetail, setAudienceDetail] = useState('');
  const [wedgeIds, setWedgeIds] = useState(['simpler']);
  const [voiceIds, setVoiceIds] = useState(['founder_raw']);

  const [stageId, setStageId] = useState('launch');
  const [monetizationIds, setMonetizationIds] = useState(['freemium']);
  const [guardrailIds, setGuardrailIds] = useState(['organic_only', 'approval_required']);
  const [customLiveUrl, setCustomLiveUrl] = useState('');
  const [showUrlField, setShowUrlField] = useState(false);

  const [selectedPriorities, setSelectedPriorities] = useState(['market_research', 'launch_demo']);
  const [userTouchedPriorities, setUserTouchedPriorities] = useState(false);
  const [instructions, setInstructions] = useState('');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  const statusLoading = Boolean(isOpen && projectName && loadedForProject !== projectName);

  useEffect(() => {
    if (!isOpen || !projectName) {
      setLoadedForProject(null);
      return undefined;
    }
    let active = true;
    setStep(1);
    setErrorMsg(null);
    setNorthStarIds([originDepartment === 'sales' ? 'sales_pipeline' : 'first_users']);
    setAudienceIds(['b2b']);
    setAudienceDetail('');
    setWedgeIds(['simpler']);
    setVoiceIds(['founder_raw']);
    setMonetizationIds(['freemium']);
    setGuardrailIds(['organic_only', 'approval_required']);
    setCustomLiveUrl('');
    setInstructions('');
    setUserTouchedPriorities(false);

    const fallbackName = projectName
      .split(/[-_]+/)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

    (async () => {
      try {
        const headers = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company/status`,
          { headers }
        );
        if (!active) return;
        let detectedUrl = liveUrl || '';
        let nameFromWorkspace = fallbackName;
        let hasContent = true;
        if (res.ok) {
          const data = await res.json();
          hasContent = Boolean(data.hasProjectContent);
          nameFromWorkspace = data.defaultCompanyName || fallbackName;
          detectedUrl = data.detectedLiveUrl || liveUrl || '';
        }
        const initialStage = detectedUrl ? 'live' : 'launch';
        const initialNorthStars =
          originDepartment === 'sales'
            ? ['sales_pipeline']
            : detectedUrl
              ? ['first_revenue']
              : ['first_users'];
        setHasProjectContent(hasContent);
        setResolvedCompanyName(nameFromWorkspace);
        setCustomLiveUrl(detectedUrl);
        setShowUrlField(Boolean(detectedUrl));
        setStageId(initialStage);
        setNorthStarIds(initialNorthStars);
      } catch {
        if (!active) return;
        const initialStage = liveUrl ? 'live' : 'launch';
        setHasProjectContent(true);
        setResolvedCompanyName(fallbackName);
        setCustomLiveUrl(liveUrl || '');
        setShowUrlField(Boolean(liveUrl));
        setStageId(initialStage);
      } finally {
        if (active) setLoadedForProject(projectName);
      }
    })();

    return () => {
      active = false;
    };
  }, [isOpen, projectName, liveUrl, originDepartment]);

  // Auto-sync Step 5 priorities with founder's multi-select choices & boundaries until manually edited
  useEffect(() => {
    if (userTouchedPriorities) {
      if (guardrailIds.includes('no_cold_outbound')) {
        setSelectedPriorities((prev) => {
          const next = prev.filter((id) => id !== 'outbound_sales');
          return next.length > 0 ? next : ['market_research'];
        });
      }
      return;
    }
    setSelectedPriorities(
      computeRecommendedPriorities({
        northStarIds,
        audienceIds,
        monetizationIds,
        stageId,
        guardrailIds,
        originDepartment,
      })
    );
  }, [
    northStarIds,
    audienceIds,
    monetizationIds,
    stageId,
    guardrailIds,
    originDepartment,
    userTouchedPriorities,
  ]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isSubmitting) {
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const stageObj = useMemo(
    () => STAGE_OPTIONS.find((o) => o.id === stageId) || STAGE_OPTIONS[1],
    [stageId]
  );

  const handleToggleGuardrail = (id) => {
    setGuardrailIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleAdvanceFromStep4 = (e) => {
    e?.preventDefault();
    const cleanUrl = customLiveUrl.trim();
    if (cleanUrl && !/^https?:\/\/.+/i.test(cleanUrl)) {
      setErrorMsg('URL must start with https:// or http://');
      return;
    }
    setErrorMsg(null);
    setStep(5);
  };

  const handleTogglePriority = (id) => {
    setUserTouchedPriorities(true);
    setSelectedPriorities((prev) => toggleNonEmptyList(prev, id));
    setErrorMsg(null);
  };

  const handleSubmit = useCallback(
    async (e) => {
      e?.preventDefault();
      if (!projectName || isSubmitting) return;

      const cleanUrl = customLiveUrl.trim();
      if (cleanUrl && !/^https?:\/\/.+/i.test(cleanUrl)) {
        setErrorMsg('URL must start with https:// or http://');
        return;
      }

      const fallbackName = projectName
        .split(/[-_]+/)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      const finalName = (resolvedCompanyName || fallbackName).trim();
      const cleanNiche = audienceDetail.trim();
      const cleanInstructions = instructions.trim();

      const northStarLabels = NORTH_STAR_OPTIONS.filter((o) =>
        northStarIds.includes(o.id)
      ).map((o) => o.label);
      const audienceLabels = AUDIENCE_OPTIONS.filter((o) =>
        audienceIds.includes(o.id)
      ).map((o) => o.label);
      const wedgeLabels = WEDGE_OPTIONS.filter((w) => wedgeIds.includes(w.id)).map(
        (w) => w.label
      );
      const chosenVoiceObjs = VOICE_OPTIONS.filter((v) => voiceIds.includes(v.id));
      const voiceSummary = chosenVoiceObjs
        .map((v) => `${v.label} (${v.desc})`)
        .join(' + ');
      const monetizationLabels = MONETIZATION_OPTIONS.filter((m) =>
        monetizationIds.includes(m.id)
      ).map((m) => m.label);
      const guardrailRules = GUARDRAIL_OPTIONS.filter((g) => guardrailIds.includes(g.id)).map(
        (g) => g.ruleText
      );
      const chosenPriorityObjs = PRIORITY_OPTIONS.filter((p) =>
        selectedPriorities.includes(p.id)
      );
      const priorityLabels = chosenPriorityObjs.map((p) => p.label);

      const audienceText = audienceLabels.join(' + ');
      const monetizationText = monetizationLabels.join(' + ');
      const northStarText = northStarLabels.join(' · ');

      const summaryGoal = [
        `30-day goals: ${northStarText}`,
        `For: ${cleanNiche ? `${audienceText} (${cleanNiche})` : audienceText}`,
        wedgeLabels.length > 0 ? `Wedge: ${wedgeLabels.join(', ')}` : '',
        `Stage: ${stageObj.label} (${monetizationText})`,
        cleanInstructions ? `Notes: ${cleanInstructions}` : '',
      ]
        .filter(Boolean)
        .join(' · ');

      setIsSubmitting(true);
      setErrorMsg(null);
      try {
        const sessionHeaders = await getAgentaSessionHeaders();
        const res = await fetch(
          `${API_BASE_URL}/api/projects/${encodeURIComponent(projectName)}/company`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...sessionHeaders,
            },
            body: JSON.stringify({
              name: finalName,
              founderGoal: summaryGoal,
              ...(cleanUrl ? { liveUrl: cleanUrl } : {}),
              onboardingProfile: {
                northStar: northStarText,
                audience: audienceText,
                ...(cleanNiche ? { audienceDetail: cleanNiche } : {}),
                wedges: wedgeLabels,
                voice: voiceSummary,
                monetization: monetizationText,
                stage: stageObj.label,
                guardrails: guardrailRules,
                priorities: priorityLabels,
                ...(cleanInstructions ? { instructions: cleanInstructions } : {}),
              },
            }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && data?.code === 'empty_project_scaffold') {
          setHasProjectContent(false);
          setIsSubmitting(false);
          return;
        }
        if (!res.ok || !data?.company) {
          throw new Error(data?.detail || `Could not create company (HTTP ${res.status})`);
        }
        const kickoffPrompt = buildKickoffPrompt({
          companyName: data.company.name || finalName,
          northStarLabels,
          audienceLabels,
          audienceDetail: cleanNiche,
          wedgeLabels,
          voiceSummary: chosenVoiceObjs.map((v) => v.label).join(' + '),
          stageObj,
          monetizationLabels,
          guardrailRules,
          selectedPriorityObjs: chosenPriorityObjs,
          instructions: cleanInstructions,
          liveUrl: cleanUrl || null,
        });
        onCompanyCreated?.(data.company, kickoffPrompt);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      projectName,
      isSubmitting,
      resolvedCompanyName,
      northStarIds,
      audienceIds,
      audienceDetail,
      wedgeIds,
      voiceIds,
      stageObj,
      monetizationIds,
      guardrailIds,
      selectedPriorities,
      instructions,
      customLiveUrl,
      onCompanyCreated,
    ]
  );

  if (!isOpen || typeof document === 'undefined') return null;

  const stepMeta =
    step === 1
      ? { squircle: 'hq', title: 'What wins matter most in the next 30 days?' }
      : step === 2
        ? { squircle: 'product', title: 'Who is this for, and why will they switch?' }
        : step === 3
          ? { squircle: 'growth', title: 'How should your company sound in public?' }
          : step === 4
            ? { squircle: 'finance', title: 'Stage, monetization & boundaries' }
            : { squircle: 'hq', title: 'Where should your team start?' };

  return createPortal(
    <div
      className="co-onboard-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) {
          onClose?.();
        }
      }}
    >
      {statusLoading ? (
        <div className="co-onboard-card co-onboard-card--compact" role="dialog" aria-modal="true">
          <div className="co-onboard-loading">
            <span className="co-onboard-spinner" />
            <span>Loading…</span>
          </div>
        </div>
      ) : !hasProjectContent ? (
        <div
          className="co-onboard-card co-onboard-card--compact"
          role="dialog"
          aria-modal="true"
          aria-labelledby="co-onboard-empty-title"
        >
          <div className="co-onboard-card__head">
            <DepartmentSquircleIcon id="engineering" size={36} />
            <span id="co-onboard-empty-title" className="co-onboard-card__title">
              Build your app first
            </span>
            <button
              type="button"
              className="co-onboard-card__close"
              onClick={() => onClose?.()}
              aria-label="Close"
            >
              <CloseGlyph />
            </button>
          </div>

          <p className="co-onboard-card__desc">
            Build your first feature in Studio before unlocking your company.
          </p>

          <div className="co-onboard-card__footer">
            <button
              type="button"
              className="co-onboard-card__cta"
              onClick={() => onClose?.()}
            >
              Continue in Studio
            </button>
          </div>
        </div>
      ) : (
        <div
          className="co-onboard-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="co-onboard-step-title"
        >
          <div className="co-onboard-card__head">
            <DepartmentSquircleIcon id={stepMeta.squircle} size={36} />
            <span id="co-onboard-step-title" className="co-onboard-card__title">
              {stepMeta.title}
            </span>
            <div className="co-onboard-card__meta">
              <span className="co-onboard-card__pill">{step} / 5</span>
              <button
                type="button"
                className="co-onboard-card__close"
                disabled={isSubmitting}
                onClick={() => onClose?.()}
                aria-label="Close"
              >
                <CloseGlyph />
              </button>
            </div>
          </div>

          {step === 1 ? (
            <div key="step-1" className="co-onboard-step-body">
              <div className="co-onboard-options" role="group" aria-label="30-day wins">
                {NORTH_STAR_OPTIONS.map((opt) => {
                  const selected = northStarIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      className={`co-onboard-option ${selected ? 'is-selected' : ''}`}
                      onClick={() =>
                        setNorthStarIds((prev) => toggleNonEmptyList(prev, opt.id))
                      }
                    >
                      <span
                        className={`co-onboard-indicator co-onboard-indicator--checkbox ${
                          selected ? 'is-checked' : ''
                        }`}
                        aria-hidden="true"
                      >
                        {selected ? <CheckIcon /> : null}
                      </span>
                      <span className="co-onboard-option__body">
                        <span className="co-onboard-option__label">{opt.label}</span>
                        <span className="co-onboard-option__desc">{opt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="co-onboard-card__footer">
                <button
                  type="button"
                  className="co-onboard-card__cta"
                  onClick={() => setStep(2)}
                >
                  Continue
                </button>
              </div>
            </div>
          ) : step === 2 ? (
            <form
              key="step-2"
              className="co-onboard-step-body"
              onSubmit={(e) => {
                e.preventDefault();
                setStep(3);
              }}
            >
              <div className="co-onboard-grid-2" role="group" aria-label="Target audiences">
                {AUDIENCE_OPTIONS.map((opt) => {
                  const selected = audienceIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      className={`co-onboard-option ${selected ? 'is-selected' : ''}`}
                      onClick={() =>
                        setAudienceIds((prev) => toggleNonEmptyList(prev, opt.id))
                      }
                    >
                      <span
                        className={`co-onboard-indicator co-onboard-indicator--checkbox ${
                          selected ? 'is-checked' : ''
                        }`}
                        aria-hidden="true"
                      >
                        {selected ? <CheckIcon /> : null}
                      </span>
                      <span className="co-onboard-option__body">
                        <span className="co-onboard-option__label">{opt.label}</span>
                        <span className="co-onboard-option__desc">{opt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <input
                type="text"
                className="co-onboard-inline-input"
                value={audienceDetail}
                onChange={(e) => setAudienceDetail(e.target.value)}
                placeholder="Specific niche or role, e.g. coffee roasters, React devs (optional)"
                spellCheck={false}
              />

              <div className="co-onboard-group">
                <span className="co-onboard-group__label">Why they pick yours</span>
                <div className="co-onboard-pills" role="group" aria-label="Core wedge">
                  {WEDGE_OPTIONS.map((w) => {
                    const selected = wedgeIds.includes(w.id);
                    return (
                      <button
                        key={w.id}
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        className={`co-onboard-pill ${selected ? 'is-selected' : ''}`}
                        onClick={() =>
                          setWedgeIds((prev) => toggleNonEmptyList(prev, w.id))
                        }
                      >
                        <span
                          className={`co-onboard-pill__check ${
                            selected ? 'is-checked' : ''
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? <CheckIcon size={8.5} /> : null}
                        </span>
                        <span>{w.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="co-onboard-card__footer">
                <button
                  type="button"
                  className="co-onboard-card__back"
                  onClick={() => setStep(1)}
                >
                  Back
                </button>
                <button type="submit" className="co-onboard-card__cta">
                  Continue
                </button>
              </div>
            </form>
          ) : step === 3 ? (
            <div key="step-3" className="co-onboard-step-body">
              <div className="co-onboard-options" role="group" aria-label="Brand voice">
                {VOICE_OPTIONS.map((opt) => {
                  const selected = voiceIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      className={`co-onboard-option ${selected ? 'is-selected' : ''}`}
                      onClick={() =>
                        setVoiceIds((prev) => toggleNonEmptyList(prev, opt.id))
                      }
                    >
                      <span
                        className={`co-onboard-indicator co-onboard-indicator--checkbox ${
                          selected ? 'is-checked' : ''
                        }`}
                        aria-hidden="true"
                      >
                        {selected ? <CheckIcon /> : null}
                      </span>
                      <span className="co-onboard-option__body">
                        <span className="co-onboard-option__label">{opt.label}</span>
                        <span className="co-onboard-option__desc">{opt.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="co-onboard-card__footer">
                <button
                  type="button"
                  className="co-onboard-card__back"
                  onClick={() => setStep(2)}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="co-onboard-card__cta"
                  onClick={() => setStep(4)}
                >
                  Continue
                </button>
              </div>
            </div>
          ) : step === 4 ? (
            <form key="step-4" className="co-onboard-step-body" onSubmit={handleAdvanceFromStep4}>
              <div className="co-onboard-group">
                <span className="co-onboard-group__label">Current stage</span>
                <div className="co-onboard-grid-2" role="radiogroup" aria-label="Product stage">
                  {STAGE_OPTIONS.map((opt) => {
                    const selected = opt.id === stageId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`co-onboard-option co-onboard-option--compact ${
                          selected ? 'is-selected' : ''
                        }`}
                        onClick={() => {
                          setStageId(opt.id);
                          setErrorMsg(null);
                        }}
                      >
                        <span
                          className={`co-onboard-indicator co-onboard-indicator--radio ${
                            selected ? 'is-checked' : ''
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? <span className="co-onboard-radio-dot" /> : null}
                        </span>
                        <span className="co-onboard-option__label">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {showUrlField ? (
                <input
                  type="url"
                  className="co-onboard-inline-input"
                  value={customLiveUrl}
                  onChange={(e) => setCustomLiveUrl(e.target.value)}
                  placeholder="https://your-app.com (optional)"
                  spellCheck={false}
                />
              ) : (
                <button
                  type="button"
                  className="co-onboard-url-toggle"
                  onClick={() => setShowUrlField(true)}
                >
                  + Add live website URL
                </button>
              )}

              <div className="co-onboard-group">
                <span className="co-onboard-group__label">Monetization</span>
                <div className="co-onboard-pills" role="group" aria-label="Monetization models">
                  {MONETIZATION_OPTIONS.map((m) => {
                    const selected = monetizationIds.includes(m.id);
                    return (
                      <button
                        key={m.id}
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        className={`co-onboard-pill ${selected ? 'is-selected' : ''}`}
                        onClick={() =>
                          setMonetizationIds((prev) => toggleNonEmptyList(prev, m.id))
                        }
                      >
                        <span
                          className={`co-onboard-pill__check ${
                            selected ? 'is-checked' : ''
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? <CheckIcon size={8.5} /> : null}
                        </span>
                        <span>{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="co-onboard-group">
                <span className="co-onboard-group__label">Boundaries</span>
                <div className="co-onboard-options" role="group" aria-label="Boundaries">
                  {GUARDRAIL_OPTIONS.map((g) => {
                    const selected = guardrailIds.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        role="checkbox"
                        aria-checked={selected}
                        className={`co-onboard-option co-onboard-option--compact ${
                          selected ? 'is-selected' : ''
                        }`}
                        onClick={() => handleToggleGuardrail(g.id)}
                      >
                        <span
                          className={`co-onboard-indicator co-onboard-indicator--checkbox ${
                            selected ? 'is-checked' : ''
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? <CheckIcon /> : null}
                        </span>
                        <span className="co-onboard-option__label">{g.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {errorMsg ? <div className="co-onboard-error">{errorMsg}</div> : null}

              <div className="co-onboard-card__footer">
                <button
                  type="button"
                  className="co-onboard-card__back"
                  onClick={() => setStep(3)}
                >
                  Back
                </button>
                <button type="submit" className="co-onboard-card__cta">
                  Continue
                </button>
              </div>
            </form>
          ) : (
            <form key="step-5" className="co-onboard-step-body" onSubmit={handleSubmit}>
              <div className="co-onboard-options" role="group" aria-label="Starting focus">
                {PRIORITY_OPTIONS.map((opt) => {
                  const selected = selectedPriorities.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      disabled={isSubmitting}
                      className={`co-onboard-option co-onboard-option--compact ${
                        selected ? 'is-selected' : ''
                      }`}
                      onClick={() => handleTogglePriority(opt.id)}
                    >
                      <span
                        className={`co-onboard-indicator co-onboard-indicator--checkbox ${
                          selected ? 'is-checked' : ''
                        }`}
                        aria-hidden="true"
                      >
                        {selected ? <CheckIcon /> : null}
                      </span>
                      <span className="co-onboard-option__row">
                        <span className="co-onboard-option__label">{opt.label}</span>
                        <span className="co-onboard-option__tag">{opt.deptTag}</span>
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="co-onboard-instructions">
                <div className="co-onboard-instructions__head">
                  <label
                    htmlFor="co-onboard-instructions-input"
                    className="co-onboard-instructions__label"
                  >
                    Instructions
                  </label>
                  <span className="co-onboard-instructions__opt">Optional</span>
                </div>
                <textarea
                  id="co-onboard-instructions-input"
                  className="co-onboard-instructions__box"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  disabled={isSubmitting}
                  placeholder="Share your vision in your own words, key competitors, links, or rules for your team…"
                />
              </div>

              {errorMsg ? <div className="co-onboard-error">{errorMsg}</div> : null}

              <div className="co-onboard-card__footer">
                <button
                  type="button"
                  className="co-onboard-card__back"
                  disabled={isSubmitting}
                  onClick={() => setStep(4)}
                >
                  Back
                </button>
                <button
                  type="submit"
                  className="co-onboard-card__cta"
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <>
                      <span className="co-onboard-spinner" />
                      <span>Starting…</span>
                    </>
                  ) : (
                    'Start Company'
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>,
    document.body
  );
}
