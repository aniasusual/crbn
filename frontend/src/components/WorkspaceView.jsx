import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import ChatPanel from './ChatPanel';
import CompanyChatPanel from './company/CompanyChatPanel';
import PreviewPanel from './PreviewPanel';
import './WorkspaceView.css';

export default function WorkspaceView({
  messages,
  onSendMessage,
  onToolResponse,
  isConnected,
  isAgentRunning,
  agentStatus = null,
  onClearStatus,
  onClearContext,
  onUndoClear,
  previewData,
  lastChangeTimestamp,
  onStopPreview,
  _onGoBack,
  projectName,
  template,
  _projectName,
  pendingApproval,
  onApproveCommand,
  onDenyCommand,
  pendingAsk = null,
  pendingDeployCredential = null,
  onSubmitDeployCredential = null,
  onCancelDeployCredential = null,
  deployment = null,
  liveUrl = null,
  isDeploying = false,
  onDeployProject = null,
  hardwareInfo,
  models = [],
  providers = [],
  selectedModel,
  onSelectModel,
  reasoningEffort = null,
  onSelectReasoningEffort = null,
  openModelSelectorRequest = null,
  onRefreshModels,
  contextTelemetry,
  onStopAgent,
  todoState,
  checkpointTimeline = [],
  onRewindToStep = null,
  input,
  onInputChange,
  activeBranch = 'main',
  branches = [],
  onSelectBranch,
  onCreateBranch,
  onDeleteBranch,
  onBranchFromStep,
  mcpState = null,
  onReloadMcp = null,
  pluginsState = null,
  onReloadPlugins = null,
  mode = 'build',
  onToggleMode = null,
  pendingPlanProposal = null,
  onApprovePlan = null,
  onRefinePlan = null,
  onRefreshTab = null,
  queuedMessages = null,
  onRemoveQueuedMessage = null,
  sessions = [],
  activeSessionId = null,
  isSessionsDrawerOpen = false,
  onToggleSessionsDrawer = null,
  onCreateSession = null,
  onSwitchSession = null,
  onDeleteSession = null,
  onRenameSession = null,
  availableCommands = [],
  activeDepartment = 'engineering',
  onSelectDepartment = null,
  dashboardUpdateSignal = null,
  runningDepartments = {},
  cosNotificationSignal = null,
  agentSpecUpdateSignal = null,
  onOpenModelSelector = null,
  onSendTaskToEngineering = null,
}) {
  const resolvedProjectName = projectName || _projectName;
  const [localChatBusy, setLocalChatBusy] = useState({});
  const [chatAgentId, setChatAgentId] = useState(() =>
    activeDepartment === 'engineering' ? 'engineering' : 'ops'
  );
  const [openFileRequest, setOpenFileRequest] = useState(null);
  const [customSplitWidth, setCustomSplitWidth] = useState(null);
  const [localSpecSyncEvent, setLocalSpecSyncEvent] = useState(null);
  const [companyAgents, setCompanyAgents] = useState([]);
  const prevProjectRef = useRef(resolvedProjectName);
  const prevDeptRef = useRef(activeDepartment);

  useEffect(() => {
    if (prevProjectRef.current !== resolvedProjectName) {
      prevProjectRef.current = resolvedProjectName;
      prevDeptRef.current = activeDepartment;
      setChatAgentId(activeDepartment === 'engineering' ? 'engineering' : 'ops');
      setOpenFileRequest(null);
      setLocalSpecSyncEvent(null);
      setCompanyAgents([]);
      return;
    }
    if (prevDeptRef.current !== activeDepartment) {
      const wasEngineering = prevDeptRef.current === 'engineering';
      prevDeptRef.current = activeDepartment;
      if (activeDepartment === 'engineering') {
        setChatAgentId('engineering');
      } else if (wasEngineering) {
        setChatAgentId('ops');
      }
    }
  }, [resolvedProjectName, activeDepartment]);
  const handleAgentSpecSynced = useCallback((agentId, spec, source) => {
    if (!agentId || !spec) return;
    setLocalSpecSyncEvent({
      agentId,
      spec,
      source,
      seq: Date.now() + Math.random(),
    });
  }, []);

  const effectiveAgentSpecEvent = useMemo(() => {
    if (!localSpecSyncEvent) return agentSpecUpdateSignal;
    if (!agentSpecUpdateSignal) return localSpecSyncEvent;
    return (agentSpecUpdateSignal.seq || 0) > (localSpecSyncEvent.seq || 0)
      ? agentSpecUpdateSignal
      : localSpecSyncEvent;
  }, [localSpecSyncEvent, agentSpecUpdateSignal]);

  const handleOpenFileFromChat = useCallback(
    (filePath, agentId = null, department = null) => {
      if (!filePath || typeof filePath !== 'string') return;
      setOpenFileRequest({
        path: filePath,
        agentId: agentId || chatAgentId || null,
        department: department || activeDepartment,
        timestamp: Date.now(),
      });
    },
    [activeDepartment, chatAgentId]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onCustomFileOpen = (evt) => {
      const path = evt?.detail?.path;
      if (path) {
        handleOpenFileFromChat(path, evt?.detail?.agentId, evt?.detail?.department);
      }
    };
    window.addEventListener('crbn:open-chat-file', onCustomFileOpen);
    return () => window.removeEventListener('crbn:open-chat-file', onCustomFileOpen);
  }, [handleOpenFileFromChat]);
  // Department Dock clicks: only change the right-side preview/dashboard (except Engineering).
  // Non-engineering departments keep Chief of Staff (`ops`) in chat unless the user explicitly
  // picked another agent from the top-left AgentHierarchyDropdown.
  const handleDepartmentChange = useCallback(
    (nextDept) => {
      if (!nextDept) return;
      prevDeptRef.current = nextDept;
      if (nextDept === 'engineering') {
        setChatAgentId('engineering');
      } else {
        setChatAgentId((prev) => (!prev || prev === 'engineering' ? 'ops' : prev));
      }
      onSelectDepartment?.(nextDept);
    },
    [onSelectDepartment]
  );

  const handleSelectActiveAgent = useCallback((agentId) => {
    setChatAgentId(agentId || 'ops');
  }, []);

  // Top-left AgentHierarchyDropdown: switches strictly the left-side chat agent
  // (and switches right-side stage to Live Preview only if Engineering Agent is selected).
  const handleNavigateToAgent = useCallback(
    (targetDept, targetAgentId = null, row = null) => {
      const nextAgentId = String(
        row?.id || targetAgentId || (targetDept === 'engineering' ? 'engineering' : 'ops')
      ).trim();
      setChatAgentId(nextAgentId || 'ops');
      if (nextAgentId === 'engineering' && activeDepartment !== 'engineering') {
        prevDeptRef.current = 'engineering';
        onSelectDepartment?.('engineering');
      }
    },
    [activeDepartment, onSelectDepartment]
  );

  const showEngineeringBuilderChat = chatAgentId === 'engineering';
  const handleCompanyChatStatus = useCallback(({ department, busy, hitlCount }) => {
    setLocalChatBusy((prev) => {
      const prevEntry = prev[department];
      if (prevEntry?.busy === busy && prevEntry?.hitlCount === hitlCount) return prev;
      return { ...prev, [department]: { busy, hitlCount } };
    });
  }, []);
  const mergedRunningDepts = useMemo(() => {
    const next = { ...runningDepartments };
    for (const [dept, st] of Object.entries(localChatBusy)) {
      if (st?.busy) next[dept] = true;
    }
    return next;
  }, [runningDepartments, localChatBusy]);

  const isEngRunning = Boolean(
    isAgentRunning ?? (agentStatus === 'generating' || agentStatus === 'retrying')
  );
  const isDragging = useRef(false);
  const leftPanelRef = useRef(null);
  const rightPanelRef = useRef(null);


  const handleMouseDown = useCallback((_e) => {
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    // Disable pointer events on the preview iframe to prevent it from swallowing mouseup events
    if (rightPanelRef.current) {
      rightPanelRef.current.style.pointerEvents = 'none';
    }
  }, []);

  const handleMouseUp = useCallback(() => {
    if (isDragging.current) {
      isDragging.current = false;
      document.body.style.cursor = 'default';
      document.body.style.userSelect = 'auto';

      // Restore pointer events
      if (rightPanelRef.current) {
        rightPanelRef.current.style.pointerEvents = 'auto';
      }
    }
  }, []);

  const handleMouseMove = useCallback((e) => {
    if (!isDragging.current) return;

    let newWidth = e.clientX;
    const minWidth = Math.max(320, window.innerWidth * 0.22);
    const maxWidth = Math.min(window.innerWidth - 320, window.innerWidth * 0.8);
    if (newWidth < minWidth) newWidth = minWidth;
    if (newWidth > maxWidth) newWidth = maxWidth;

    setCustomSplitWidth(newWidth);
    if (leftPanelRef.current) {
      leftPanelRef.current.style.width = `${newWidth}px`;
    }
  }, []);

  useEffect(() => {
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [handleMouseMove, handleMouseUp]);

  return (
    <div className="workspace-container">
      <div className="workspace">
        <div
          className="workspace__left"
          ref={leftPanelRef}
          style={{
            width: customSplitWidth
              ? `${customSplitWidth}px`
              : isSessionsDrawerOpen
              ? '46%'
              : '40%',
            minWidth: 320,
          }}
        >
          <div
            style={{
              display: showEngineeringBuilderChat ? 'flex' : 'none',
              flexDirection: 'column',
              width: '100%',
              maxWidth: '100%',
              minWidth: 0,
              height: '100%',
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
          <ChatPanel
            messages={messages}
            onSendMessage={onSendMessage}
            onToolResponse={onToolResponse}
            isConnected={isConnected}
            isAgentRunning={isEngRunning}
            agentStatus={agentStatus}
            onClearStatus={onClearStatus}
            onClearContext={onClearContext}
            onUndoClear={onUndoClear}
            pendingApproval={pendingApproval}
            onApproveCommand={onApproveCommand}
            onDenyCommand={onDenyCommand}
            pendingAsk={pendingAsk}
            pendingDeployCredential={pendingDeployCredential}
            onSubmitDeployCredential={onSubmitDeployCredential}
            onCancelDeployCredential={onCancelDeployCredential}
            models={models}
            providers={providers}
            selectedModel={selectedModel}
            hardwareInfo={hardwareInfo}
            onSelectModel={onSelectModel}
            reasoningEffort={reasoningEffort}
            onSelectReasoningEffort={onSelectReasoningEffort}
            openModelSelectorRequest={openModelSelectorRequest}
            onRefreshModels={onRefreshModels}
            contextTelemetry={contextTelemetry}
            onStopAgent={onStopAgent}
            todoState={todoState}
            checkpointTimeline={checkpointTimeline}
            onRewindToStep={onRewindToStep}
            input={input}
            onInputChange={onInputChange}
            projectName={projectName || _projectName}
            activeBranch={activeBranch}
            branches={branches}
            onSelectBranch={onSelectBranch}
            onCreateBranch={onCreateBranch}
            onDeleteBranch={onDeleteBranch}
            onBranchFromStep={onBranchFromStep}
            mcpState={mcpState}
            onReloadMcp={onReloadMcp}
            pluginsState={pluginsState}
            onReloadPlugins={onReloadPlugins}
            mode={mode}
            onToggleMode={onToggleMode}
            pendingPlanProposal={pendingPlanProposal}
            onApprovePlan={onApprovePlan}
            onRefinePlan={onRefinePlan}
            onRefreshTab={onRefreshTab}
            queuedMessages={queuedMessages}
            onRemoveQueuedMessage={onRemoveQueuedMessage}
            sessions={sessions}
            activeSessionId={activeSessionId}
            isSessionsDrawerOpen={isSessionsDrawerOpen}
            onToggleSessionsDrawer={onToggleSessionsDrawer}
            onCreateSession={onCreateSession}
            onSwitchSession={onSwitchSession}
            onDeleteSession={onDeleteSession}
            onRenameSession={onRenameSession}
            availableCommands={availableCommands}
            onOpenFile={(filePath) => handleOpenFileFromChat(filePath, 'engineering', 'engineering')}
            companyAgents={companyAgents}
            onNavigateToAgent={handleNavigateToAgent}
          />
          </div>
          <div
            style={{
              display: !showEngineeringBuilderChat ? 'flex' : 'none',
              flexDirection: 'column',
              width: '100%',
              maxWidth: '100%',
              minWidth: 0,
              height: '100%',
              minHeight: 0,
              overflow: 'hidden',
            }}
          >
            <CompanyChatPanel
              projectName={resolvedProjectName}
              onSelectDepartment={handleDepartmentChange}
              selectedAgentId={showEngineeringBuilderChat ? 'ops' : chatAgentId}
              onSelectAgentId={handleSelectActiveAgent}
              onNavigateToAgent={handleNavigateToAgent}
              onCompanyAgentsLoaded={setCompanyAgents}
              selectedModel={selectedModel}
              models={models}
              providers={providers}
              onRefreshModels={onRefreshModels}
              reasoningEffort={reasoningEffort}
              onSelectReasoningEffort={onSelectReasoningEffort}
              onOpenModelSelector={onOpenModelSelector}
              isEngineeringRunning={isEngRunning}
              runningDepartments={mergedRunningDepts}
              cosNotificationSignal={cosNotificationSignal}
              onStatusChange={handleCompanyChatStatus}
              mcpState={mcpState}
              onReloadMcp={onReloadMcp}
              pluginsState={pluginsState}
              onReloadPlugins={onReloadPlugins}
              isSessionsDrawerOpen={isSessionsDrawerOpen}
              onToggleSessionsDrawer={onToggleSessionsDrawer}
              onOpenFile={handleOpenFileFromChat}
              agentSpecSyncEvent={effectiveAgentSpecEvent}
              onAgentSpecSynced={(agId, spec) => handleAgentSpecSynced(agId, spec, 'chat')}
            />
          </div>
        </div>

        <div className="workspace__splitter" onMouseDown={handleMouseDown} />

        <div className="workspace__right" ref={rightPanelRef}>
          <PreviewPanel
            projectName={projectName || _projectName}
            previewData={previewData}
            onStopPreview={onStopPreview}
            lastChangeTimestamp={lastChangeTimestamp}
            template={template}
            isAgentRunning={isEngRunning}
            runningDepartments={mergedRunningDepts}
            activeDepartment={activeDepartment}
            onSelectDepartment={handleDepartmentChange}
            selectedAgentId={null}
            onSelectAgentId={null}
            onNavigateToAgent={null}
            dashboardUpdateSignal={dashboardUpdateSignal}
            selectedModel={selectedModel}
            reasoningEffort={reasoningEffort}
            onSelectReasoningEffort={onSelectReasoningEffort}
            models={models}
            providers={providers}
            onRefreshModels={onRefreshModels}
            onOpenModelSelector={onOpenModelSelector}
            onSendTaskToEngineering={onSendTaskToEngineering}
            openFileRequest={openFileRequest}
            agentSpecSyncEvent={effectiveAgentSpecEvent}
            onAgentSpecSynced={(agId, spec) => handleAgentSpecSynced(agId, spec, 'panel')}
            deployment={deployment}
            liveUrl={liveUrl}
            latestCheckpointCommit={
              checkpointTimeline.length > 0
                ? checkpointTimeline[checkpointTimeline.length - 1]?.commit_hash || null
                : null
            }
            isDeploying={isDeploying}
            onDeployProject={onDeployProject}
          />
        </div>
      </div>
    </div>
  );
}

