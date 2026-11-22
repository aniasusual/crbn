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
  onOpenModelSelector = null,
  onSendTaskToEngineering = null,
}) {
  const [localChatBusy, setLocalChatBusy] = useState({});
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

    // Account for the 16px padding on the left of the workspace
    let newWidth = e.clientX;
    const minWidth = Math.max(360, window.innerWidth * 0.25);
    const maxWidth = Math.min(window.innerWidth - 320, window.innerWidth * 0.8);
    if (newWidth < minWidth) newWidth = minWidth;
    if (newWidth > maxWidth) newWidth = maxWidth;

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
            width: isSessionsDrawerOpen && activeDepartment === 'engineering' ? '46%' : '40%',
            minWidth: isSessionsDrawerOpen && activeDepartment === 'engineering' ? 540 : 360,
          }}
        >
          <div
            style={{
              display: activeDepartment === 'engineering' ? 'flex' : 'none',
              flexDirection: 'column',
              width: '100%',
              height: '100%',
              minHeight: 0,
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
            onDenyCommand={onDenyCommand}
            pendingAsk={pendingAsk}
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
          />
          </div>
          <div
            style={{
              display: activeDepartment !== 'engineering' ? 'flex' : 'none',
              flexDirection: 'column',
              width: '100%',
              height: '100%',
              minHeight: 0,
            }}
          >
            <CompanyChatPanel
              projectName={projectName || _projectName}
              activeDepartment={activeDepartment}
              onSelectDepartment={onSelectDepartment}
              selectedModel={selectedModel}
              models={models}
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
              contextTelemetry={contextTelemetry}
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
            onSelectDepartment={onSelectDepartment}
            dashboardUpdateSignal={dashboardUpdateSignal}
            selectedModel={selectedModel}
            reasoningEffort={reasoningEffort}
            onSelectReasoningEffort={onSelectReasoningEffort}
            models={models}
            onOpenModelSelector={onOpenModelSelector}
            onSendTaskToEngineering={onSendTaskToEngineering}
          />
        </div>
      </div>
    </div>
  );
}

