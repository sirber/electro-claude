import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type {
  AppInfo,
  CliDefaults,
  Conversation,
  ConversationMeta,
  HistoryEntry,
  UiMessage,
  PermissionMode,
  PermissionResponse,
  SendPayload,
  Usage,
  ContextUsage,
} from '../shared/types';

const api = {
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:info'),
  cliDefaults: (cwd: string, model: string): Promise<CliDefaults> => ipcRenderer.invoke('cli:defaults', cwd, model),
  getContextUsage: (convId: string): Promise<ContextUsage | null> => ipcRenderer.invoke('claude:contextUsage', convId),
  getUsage: (): Promise<Usage> => ipcRenderer.invoke('usage:get'),
  setBadgeCount: (count: number): Promise<void> => ipcRenderer.invoke('app:badge', count),

  listConversations: (): Promise<ConversationMeta[]> => ipcRenderer.invoke('store:list'),
  loadConversation: (id: string): Promise<Conversation | null> => ipcRenderer.invoke('store:load', id),
  saveConversation: (conv: Conversation): Promise<void> => ipcRenderer.invoke('store:save', conv),
  deleteConversation: (id: string): Promise<void> => ipcRenderer.invoke('store:delete', id),

  listHistory: (): Promise<HistoryEntry[]> => ipcRenderer.invoke('history:list'),
  loadHistory: (file: string): Promise<{ messages: UiMessage[]; cwd: string; title: string } | null> =>
    ipcRenderer.invoke('history:load', file),

  pickDirectory: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickDirectory', defaultPath),

  send: (convId: string, payload: SendPayload): Promise<void> => ipcRenderer.invoke('claude:send', convId, payload),
  interrupt: (convId: string): Promise<void> => ipcRenderer.invoke('claude:interrupt', convId),
  respondPermission: (convId: string, requestId: string, response: PermissionResponse): Promise<void> =>
    ipcRenderer.invoke('claude:respond', convId, requestId, response),
  setModel: (convId: string, model: string): Promise<void> => ipcRenderer.invoke('claude:setModel', convId, model),
  setPermissionMode: (convId: string, mode: PermissionMode): Promise<void> =>
    ipcRenderer.invoke('claude:setPermissionMode', convId, mode),
  stop: (convId: string): Promise<void> => ipcRenderer.invoke('claude:stop', convId),

  onHistoryChanged: (cb: (sessionId: string, file: string) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, sessionId: string, file: string) => cb(sessionId, file);
    ipcRenderer.on('history:changed', handler);
    return () => ipcRenderer.removeListener('history:changed', handler);
  },

  onEvent: (cb: (convId: string, msg: any) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, convId: string, msg: any) => cb(convId, msg);
    ipcRenderer.on('claude:event', handler);
    return () => ipcRenderer.removeListener('claude:event', handler);
  },
};

contextBridge.exposeInMainWorld('api', api);

export type Api = typeof api;
