import { useCallback, useRef, useEffect } from 'react';
import ChatPanel from './ChatPanel';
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
  onOpenCompany = null,
}) {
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
        <div className="workspace__left" ref={leftPanelRef} style={{ width: '40%' }}>
          <ChatPanel
            messages={messages}
            onSendMessage={onSendMessage}
            onToolResponse={onToolResponse}
            isConnected={isConnected}
            isAgentRunning={isAgentRunning ?? (agentStatus === 'generating' || agentStatus === 'retrying')}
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
          />
        </div>

        <div className="workspace__splitter" onMouseDown={handleMouseDown} />

        <div className="workspace__right" ref={rightPanelRef}>
          <PreviewPanel
            projectName={projectName || _projectName}
            previewData={previewData}
            onStopPreview={onStopPreview}
            lastChangeTimestamp={lastChangeTimestamp}
            template={template}
            onOpenCompany={onOpenCompany}
          />
        </div>
      </div>

    </div>
  );
}

