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
  /** What the CLI uses when the app gives no option. Read again on each call. */
  cli?: CliDefaults;
}

export interface CliDefaults {
  /** The `model` setting, if any. Without it, the CLI uses its default model. */
  model?: string;
  /** The effort for each model id, from `modelSettings`, else from `effortLevel`. */
  effortByModel: Record<string, string>;
  effortLevel?: string;
  /** The mode that "cli" gives in the home folder. */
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
