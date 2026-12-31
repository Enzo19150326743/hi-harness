/** Driver integration protocol. Does not export the domain service. */
export {
  fileHistoryDriver,
  visibleText,
  visibleReferenceMessages,
  referenceInput,
} from './file-history.js';
export type { HistoryReferenceContent } from './workspace.js';
export type {
  DriverPort,
  DriverCapabilities,
  CapabilityDescriptor,
  CapabilityContext,
  AtomicCapability,
  ConfigDescriptor,
  Json,
  Snapshot,
  SessionOptions,
  Extension,
  Tool,
  ToolContext,
  HookName,
  HookEvent,
  ShellEnvironment,
  CustomModel,
  CustomModelCompat,
  HarnessModel,
  HarnessRateLimit,
  ModelSelection,
  HarnessInfo,
  DriverExecution,
  RunResult,
  SubagentResultRange,
  RunFailureReason,
  TokenUsage,
  ControlReceipt,
  SteerOptions,
  ApprovalDecision,
  ApprovalRequest,
  UserInputAnswers,
  UserInputRequest,
  SubagentActivity,
  NativeSessionBindings,
  NativeSessionBinding,
  PermissionMode,
  ExecutionUpdate,
  Observation,
  ObservationOptions,
  Diagnostic,
  RunEvent,
} from './api.js';
export {
  NativeExtensionHost,
  canonical,
  optional,
  traceText,
  toolFailureText,
} from './extension.js';
export { FileSessionBindings } from './session-bindings.js';
export {
  ExtensionBridge,
  bridgeRequest,
  createBridgeToolExtension,
  type BridgeConnection,
} from './bridge.js';
export { customModels, customCatalog, nativeModelRef, ModelSwitchBusyError } from './models.js';
export { UserInputDeniedError } from './execution.js';
export { isOrdinaryCommandExit } from './api.js';

export {
  WorkspaceError,
  formatReferenceTurn,
  formatReferenceContent,
  referenceTurnSeparator,
} from './workspace.js';
export type {
  HistoryMetadata,
  Workspace,
  WorkspacePort,
  WorkspaceProject,
  WorkspaceThread,
  WorkspaceDesktopProjects,
  WorkspaceThreadInput,
} from './workspace.js';
