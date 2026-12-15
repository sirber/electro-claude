import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CliDefaults, ModelInfo, PermissionMode } from '../shared/types';

const MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk']);

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

interface Merged {
  model?: string;
  effortLevel?: string;
  effortByModel: Record<string, string>;
  defaultMode?: string;
  promptSuggestionEnabled?: boolean;
}

/**
 * The Claude Code settings that apply in a folder. The CLI reads the user settings, then the
 * project settings, then the local project settings. A later file wins.
 */
function mergedSettings(cwd: string): Merged {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const files = [
    path.join(configDir, 'settings.json'),
    path.join(cwd, '.claude', 'settings.json'),
    path.join(cwd, '.claude', 'settings.local.json'),
  ];
  const out: Merged = { effortByModel: {} };
  for (const file of files) {
    const s = readJson(file);
    if (!s || typeof s !== 'object') continue;
    if (typeof s.model === 'string' && s.model) out.model = s.model;
    if (typeof s.effortLevel === 'string') out.effortLevel = s.effortLevel;
    for (const [id, value] of Object.entries<any>(s.modelSettings ?? {})) {
      if (typeof value?.effortLevel === 'string') out.effortByModel[id] = value.effortLevel;
    }
    const mode = s.permissions?.defaultMode;
    if (typeof mode === 'string' && MODES.has(mode)) out.defaultMode = mode;
    if (typeof s.promptSuggestionEnabled === 'boolean') out.promptSuggestionEnabled = s.promptSuggestionEnabled;
  }
  return out;
}

/**
 * The model that the CLI uses in this folder. "default" means: no --model option, so the
 * `model` setting applies, else the default model of the account.
 * Returns undefined for a model that is not in the list, such as a custom model id.
 */
function effectiveModel(model: string, merged: Merged, models: ModelInfo[]): ModelInfo | undefined {
  const name = model && model !== 'default' ? model : merged.model;
  if (!name) return models.find((m) => m.value === 'default');
  return models.find((m) => m.value === name) ?? models.find((m) => m.resolvedModel === name);
}

function resolveWith(mode: PermissionMode, merged: Merged, model: string, models: ModelInfo[]): string {
  if (mode !== 'cli') return mode;
  if (merged.defaultMode) return merged.defaultMode;
  // An unknown model gets "default" mode: the app asks rather than assume auto mode.
  return effectiveModel(model, merged, models)?.supportsAutoMode ? 'auto' : 'default';
}

/**
 * The mode to give to `claude --permission-mode`.
 * "cli" means: do what the terminal does. In print mode the CLI starts in "default" mode, which asks
 * before most commands, but the interactive CLI starts in "auto" mode when the model supports it.
 * So "cli" takes permissions.defaultMode from the settings, else "auto" when the model supports it.
 */
export function resolvePermissionMode(mode: PermissionMode, cwd: string, model: string, models: ModelInfo[]): string {
  return resolveWith(mode, mergedSettings(cwd), model, models);
}

/** The model, effort and permission mode that the CLI uses for a conversation in `cwd` with `model`. */
export function cliDefaults(models: ModelInfo[], cwd: string, model: string): CliDefaults {
  const merged = mergedSettings(cwd);
  return {
    model: merged.model,
    effortByModel: merged.effortByModel,
    effortLevel: merged.effortLevel,
    permissionMode: resolveWith('cli', merged, model, models),
  };
}

/**
 * Whether to ask the CLI for prompt suggestions. The Claude Code setting `promptSuggestionEnabled`
 * decides, so that the app does what the terminal does. Without the setting, the suggestions are on.
 */
export function promptSuggestionsEnabled(cwd: string): boolean {
  return mergedSettings(cwd).promptSuggestionEnabled !== false;
}
