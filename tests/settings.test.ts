import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import path from 'node:path';
import { cliDefaults, promptSuggestionsEnabled, resolvePermissionMode } from '../src/main/settings';
import type { ModelInfo } from '../src/shared/types';
import { cleanupTmp, setEnv, tmpDir, writeJson } from './helpers';

const models: ModelInfo[] = [
  { value: 'default', displayName: 'Default', supportsAutoMode: true },
  { value: 'opus', displayName: 'Opus', supportsAutoMode: true, resolvedModel: 'claude-opus-x' },
  { value: 'haiku', displayName: 'Haiku', supportsAutoMode: false },
];

let config: string;
let project: string;
let restoreEnv: () => void;

beforeEach(() => {
  config = tmpDir('ec-claude-');
  project = tmpDir('ec-project-');
  restoreEnv = setEnv('CLAUDE_CONFIG_DIR', config);
});

afterEach(() => {
  restoreEnv();
  cleanupTmp();
});

const user = (data: object) => writeJson(path.join(config, 'settings.json'), data);
const shared = (data: object) => writeJson(path.join(project, '.claude', 'settings.json'), data);
const local = (data: object) => writeJson(path.join(project, '.claude', 'settings.local.json'), data);

describe('resolvePermissionMode', () => {
  test('a mode that is not "cli" is used as it is', () => {
    user({ permissions: { defaultMode: 'plan' } });
    expect(resolvePermissionMode('acceptEdits', project, 'haiku', models)).toBe('acceptEdits');
  });

  test('"cli" gives auto mode when the model supports it', () => {
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('auto');
  });

  test('"cli" gives default mode when the model does not support auto mode', () => {
    expect(resolvePermissionMode('cli', project, 'haiku', models)).toBe('default');
  });

  test('"cli" gives default mode for a model that is not in the list', () => {
    expect(resolvePermissionMode('cli', project, 'my-custom-model', models)).toBe('default');
  });

  test('"cli" with the default model follows the `model` setting', () => {
    user({ model: 'haiku' });
    expect(resolvePermissionMode('cli', project, 'default', models)).toBe('default');
    user({ model: 'opus' });
    expect(resolvePermissionMode('cli', project, 'default', models)).toBe('auto');
  });

  test('the `model` setting can use the resolved model id', () => {
    user({ model: 'claude-opus-x' });
    expect(resolvePermissionMode('cli', project, 'default', models)).toBe('auto');
  });

  test('"cli" with no setting and the default model uses the default model entry', () => {
    expect(resolvePermissionMode('cli', project, 'default', models)).toBe('auto');
  });

  test('permissions.defaultMode wins over the model', () => {
    user({ permissions: { defaultMode: 'acceptEdits' } });
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('acceptEdits');
  });

  test('an unknown defaultMode is ignored', () => {
    user({ permissions: { defaultMode: 'yolo' } });
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('auto');
  });

  test('works when no settings file exists, and when a file is not valid JSON', () => {
    expect(resolvePermissionMode('cli', path.join(project, 'missing'), 'opus', models)).toBe('auto');
    writeJson(path.join(config, 'settings.json'), 'not an object');
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('auto');
  });
});

describe('the order of the settings files', () => {
  test('the project file wins over the user file, and the local file wins over both', () => {
    user({ permissions: { defaultMode: 'plan' } });
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('plan');
    shared({ permissions: { defaultMode: 'acceptEdits' } });
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('acceptEdits');
    local({ permissions: { defaultMode: 'default' } });
    expect(resolvePermissionMode('cli', project, 'opus', models)).toBe('default');
  });

  test('a file that sets nothing does not erase the value of an earlier file', () => {
    user({ model: 'haiku' });
    shared({});
    expect(cliDefaults(models, project, 'default').model).toBe('haiku');
  });

  test('CLAUDE_CONFIG_DIR replaces ~/.claude', () => {
    user({ model: 'from-config-dir' });
    expect(cliDefaults(models, project, 'default').model).toBe('from-config-dir');
  });
});

describe('cliDefaults', () => {
  test('returns the model, the effort and the mode of the folder', () => {
    user({ model: 'opus', effortLevel: 'high', modelSettings: { opus: { effortLevel: 'xhigh' } } });
    shared({ modelSettings: { haiku: { effortLevel: 'low' } } });
    expect(cliDefaults(models, project, 'default')).toEqual({
      model: 'opus',
      effortLevel: 'high',
      effortByModel: { opus: 'xhigh', haiku: 'low' },
      permissionMode: 'auto',
    });
  });

  test('a later file replaces the effort of the same model', () => {
    user({ modelSettings: { opus: { effortLevel: 'low' } } });
    local({ modelSettings: { opus: { effortLevel: 'max' } } });
    expect(cliDefaults(models, project, 'opus').effortByModel).toEqual({ opus: 'max' });
  });

  test('has no model and an empty effort map without settings', () => {
    expect(cliDefaults(models, project, 'default')).toEqual({
      model: undefined,
      effortLevel: undefined,
      effortByModel: {},
      permissionMode: 'auto',
    });
  });

  test('ignores values of the wrong type', () => {
    user({ model: 42, effortLevel: ['high'], modelSettings: { opus: { effortLevel: 5 }, haiku: null } });
    expect(cliDefaults(models, project, 'default')).toMatchObject({ model: undefined, effortLevel: undefined, effortByModel: {} });
  });

  test('the mode follows the model that the conversation uses', () => {
    expect(cliDefaults(models, project, 'haiku').permissionMode).toBe('default');
    expect(cliDefaults(models, project, 'opus').permissionMode).toBe('auto');
  });
});

describe('promptSuggestionsEnabled', () => {
  test('is on without a setting', () => {
    expect(promptSuggestionsEnabled(project)).toBe(true);
  });

  test('follows the promptSuggestionEnabled setting of the CLI', () => {
    user({ promptSuggestionEnabled: false });
    expect(promptSuggestionsEnabled(project)).toBe(false);
    user({ promptSuggestionEnabled: true });
    expect(promptSuggestionsEnabled(project)).toBe(true);
  });

  test('a later settings file wins', () => {
    user({ promptSuggestionEnabled: true });
    local({ promptSuggestionEnabled: false });
    expect(promptSuggestionsEnabled(project)).toBe(false);
  });

  test('ignores a value that is not a boolean', () => {
    user({ promptSuggestionEnabled: 'no' });
    expect(promptSuggestionsEnabled(project)).toBe(true);
  });
});
