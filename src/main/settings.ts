import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliDefaults, ModelInfo, PermissionMode } from '../shared/types';

const MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']);

function readDefaultMode(file: string): string | null {
  try {
    const mode = JSON.parse(fs.readFileSync(file, 'utf8'))?.permissions?.defaultMode;
    return typeof mode === 'string' && MODES.has(mode) ? mode : null;
  } catch {
    return null;
  }
}

/** permissions.defaultMode from the Claude Code settings, with the same order as the CLI: local project, project, user. */
export function settingsDefaultMode(cwd: string): string | null {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const files = [
    path.join(cwd, '.claude', 'settings.local.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(configDir, 'settings.json'),
  ];
  for (const f of files) {
    const mode = readDefaultMode(f);
    if (mode) return mode;
  }
  return null;
}

/**
 * The mode to give to `claude --permission-mode`.
 * "cli" means: do what the terminal does. In print mode the CLI starts in "default" mode, which asks
 * before most commands, but the interactive CLI starts in "auto" mode when the account supports it.
 * So "cli" takes permissions.defaultMode from the settings, else "auto" when the model supports it.
 */
export function resolvePermissionMode(mode: PermissionMode, cwd: string, model: string, models: ModelInfo[]): string {
  if (mode !== 'cli') return mode;
  const fromSettings = settingsDefaultMode(cwd);
  if (fromSettings) return fromSettings;
  const info = models.find((m) => m.value === (model || 'default')) ?? models.find((m) => m.value === 'default');
  return info?.supportsAutoMode ? 'auto' : 'default';
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** The model, effort and permission mode that the CLI uses when the app gives no option. */
export function cliDefaults(models: ModelInfo[]): CliDefaults {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const user = readJson(path.join(configDir, 'settings.json')) ?? {};
  const effortByModel: Record<string, string> = {};
  for (const [id, value] of Object.entries<any>(user.modelSettings ?? {})) {
    if (typeof value?.effortLevel === 'string') effortByModel[id] = value.effortLevel;
  }
  return {
    model: typeof user.model === 'string' ? user.model : undefined,
    effortByModel,
    effortLevel: typeof user.effortLevel === 'string' ? user.effortLevel : undefined,
    permissionMode: resolvePermissionMode('cli', os.homedir(), 'default', models),
  };
}
