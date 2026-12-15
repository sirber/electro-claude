/** "cli" follows the Claude Code settings: permissions.defaultMode, else auto mode when the model supports it. */
export type PermissionMode = 'cli' | 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';

export type Block =
  | { type: 'text'; text: string; i?: number }
  | { type: 'thinking'; text: string; i?: number }
  | {
      type: 'tool';
      id: string;
      name: string;
      input: any;
      partial?: string;
      result?: string;
      isError?: boolean;
      done: boolean;
      i?: number;
      /**
       * For a call to the `Agent` tool: what the subagent did, as messages. A tool call in these
       * messages can be an `Agent` call too, with its own `children`.
       */
      children?: UiMessage[];
      /** For an `Agent` call: true while the subagent works. A subagent in the background can work after the call returned. */
      running?: boolean;
      /** For an `Agent` call: what the subagent does now, from the progress events of the CLI. */
      activity?: string;
    };

export interface UiMessage {
  id: string;
  role: 'user' | 'assistant' | 'notice' | 'error';
  blocks: Block[];
  images?: string[];
  ts: number;
  streamed?: boolean;
  /** Output of a local command such as /usage or /cost: plain text with line breaks and aligned columns. */
  plain?: boolean;
  meta?: { costUsd?: number; durationMs?: number };
}

export interface ConversationMeta {
  id: string;
  title: string;
  cwd: string;
  sessionId?: string;
  model: string;
  effort: string;
  permissionMode: PermissionMode;
  createdAt: number;
  updatedAt: number;
}

export interface Conversation extends ConversationMeta {
  messages: UiMessage[];
}

export interface ImageAttachment {
  mediaType: string;
  data: string; // base64, without the data: prefix
}

export interface SendPayload {
  text: string;
  images: ImageAttachment[];
  cwd: string;
  sessionId?: string;
  model: string;
  effort: string;
  permissionMode: PermissionMode;
}

export interface ModelInfo {
  value: string;
  displayName: string;
  description?: string;
  supportedEffortLevels?: string[];
  supportsAutoMode?: boolean;
  resolvedModel?: string;
}

export interface CommandInfo {
  name: string;
  description?: string;
  argumentHint?: string;
}

export interface AppInfo {
  home: string;
  platform: string;
  claudePath: string | null;
  version?: string;
  models: ModelInfo[];
  commands: CommandInfo[];
  account?: { email?: string; organization?: string; subscriptionType?: string };
  error?: string;
}

export interface CliDefaults {
  /** The `model` setting that applies in the folder, if any. Without it, the CLI uses its default model. */
  model?: string;
  /** The effort for each model id, from `modelSettings`, else from `effortLevel`. */
  effortByModel: Record<string, string>;
  effortLevel?: string;
  /** The mode that "cli" gives for this folder and model. */
  permissionMode: string;
}

export interface PermissionResponse {
  behavior: 'allow' | 'deny';
  updatedInput?: any;
  updatedPermissions?: any[];
  message?: string;
  interrupt?: boolean;
}

export interface HistoryEntry {
  sessionId: string;
  file: string;
  cwd: string;
  title: string;
  firstPrompt: string;
  prompts: number;
  updatedAt: number;
}

/** One plan limit that the CLI reports, for example the weekly limit of all models. */
export interface UsageLimit {
  /** "weekly_all", or "weekly_scoped:<model>" for the limit of one model. */
  key: string;
  label: string;
  /** The part of the limit that is used, from 0 to 100. At 100, nothing is left. */
  percent: number;
  /** When the limit resets, as an ISO date. */
  resetsAt?: string;
  /** "normal", then warning levels when the limit is close. */
  severity: string;
}

export interface Usage {
  /** Empty when the account has no plan limits, for example with an API key. */
  limits: UsageLimit[];
  fetchedAt: number;
}

/** What the CLI says about the context window of a running conversation (`get_context_usage`). */
export interface ContextUsage {
  totalTokens: number;
  maxTokens: number;
  /** The part of the window that is used, from 0 to 100. */
  percentage: number;
  /** The model id that the CLI runs, for example "claude-opus-5-5". */
  model?: string;
}
