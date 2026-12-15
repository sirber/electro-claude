import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { CliDefaults, CommandInfo, ImageAttachment, ModelInfo, PermissionMode } from '../../shared/types';
import { store, useApp } from '../store';

const MODES: { value: PermissionMode; label: string }[] = [
  { value: 'default', label: 'Demander la permission' },
  { value: 'acceptEdits', label: 'Accepter les modifications' },
  { value: 'plan', label: 'Mode plan' },
  { value: 'auto', label: 'Mode auto' },
  { value: 'bypassPermissions', label: 'Tout autoriser' },
];

const EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];

function readImage(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      resolve({ mediaType: file.type, data: url.slice(url.indexOf(',') + 1) });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function shortPath(p: string, home?: string): string {
  return home && p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

export function Composer({ id }: { id: string }) {
  const st = useApp((s) => s.states[id]);
  const info = useApp((s) => s.info);
  const [text, setText] = useState('');
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [menuIndex, setMenuIndex] = useState(0);
  const [cli, setCli] = useState<CliDefaults | null>(null);
  // The suggestion that the user hid with Escape.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  // What the CLI uses for this conversation's folder and model. Read again when the window gets the focus,
  // because the settings files can change.
  const cwd = st?.conv.cwd ?? '';
  const chosenModel = st?.conv.model ?? 'default';
  useEffect(() => {
    if (!cwd) return;
    let live = true;
    const load = () =>
      store.cliDefaults(cwd, chosenModel).then(
        (d) => live && setCli(d),
        () => {},
      );
    load();
    window.addEventListener('focus', load);
    return () => {
      live = false;
      window.removeEventListener('focus', load);
    };
  }, [cwd, chosenModel, info?.models]);

  useEffect(() => {
    ta.current?.focus();
  }, [id]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }, [text]);

  const commands: CommandInfo[] = st?.init?.commands ?? info?.commands ?? [];
  const slash = /^\/(\S*)$/.exec(text);
  const matches = useMemo(() => {
    if (!slash) return [];
    const q = slash[1].toLowerCase();
    // Exact name first, then names that start with the text, then the other names that contain it.
    const rank = (name: string) => (name === q ? 0 : name.startsWith(q) ? 1 : 2);
    return commands
      .filter((c) => c.name.toLowerCase().includes(q))
      .sort((a, b) => rank(a.name.toLowerCase()) - rank(b.name.toLowerCase()) || a.name.localeCompare(b.name))
      .slice(0, 8);
  }, [slash?.[1], commands]);

  // A new turn makes the hidden suggestion visible again for the next suggestion.
  const working = (st?.turns ?? 0) > 0;
  useEffect(() => {
    if (working) setDismissed(null);
  }, [working]);

  if (!st) return null;
  const c = st.conv;
  const busy = st.turns > 0;
  // The gray suggestion shows only when the box is empty and Claude waits for the user.
  const suggestion = st.suggestion && st.suggestion !== dismissed && !busy && !text && !images.length && !st.permissions.length ? st.suggestion : '';
  const models: ModelInfo[] = info?.models?.length ? info.models : [{ value: 'default', displayName: 'Par défaut' }];
  const others = models.filter((m) => m.value !== 'default');

  // The conversation keeps "default", "" and "cli" to follow the CLI. The menus show the value
  // that the CLI uses instead, and picking that value goes back to following the CLI.
  const cliTarget = cli?.model
    ? (models.find((m) => m.value === cli.model) ?? models.find((m) => m.resolvedModel === cli.model))
    : models.find((m) => m.value === 'default');
  const cliModel = cliTarget?.value === 'default' ? others.find((m) => m.resolvedModel === cliTarget.resolvedModel) : cliTarget;
  // Without a match in the list (models not loaded yet, or an unknown setting), keep "default" as an option.
  const modelOptions = cliModel ? others : [{ value: 'default', displayName: cliTarget?.displayName ?? cli?.model ?? 'default' }, ...others];
  const shownModel = c.model === 'default' ? (cliModel?.value ?? 'default') : c.model;
  const runModel = models.find((m) => m.value === shownModel);

  const efforts = runModel?.supportedEffortLevels ?? EFFORTS.filter((e) => e);
  const cliEffort = (runModel?.resolvedModel && cli?.effortByModel[runModel.resolvedModel]) || cli?.effortLevel || '';
  const effortOptions = cliEffort && !efforts.includes(cliEffort) ? [cliEffort, ...efforts] : efforts;
  const shownEffort = c.effort || cliEffort;

  const cliMode = cli?.permissionMode;
  const shownMode = c.permissionMode === 'cli' ? (cliMode ?? 'cli') : c.permissionMode;

  const submit = () => {
    if (!text.trim() && !images.length) return;
    store.send(id, text, images);
    setText('');
    setImages([]);
  };

  const pickCommand = (cmd: CommandInfo) => {
    setText(`/${cmd.name} `);
    setMenuIndex(0);
    ta.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestion) {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        setText(suggestion);
        return;
      }
      if (e.key === 'Escape') {
        setDismissed(suggestion);
        return;
      }
    }
    if (matches.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMenuIndex((i) => (i + 1) % matches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMenuIndex((i) => (i - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        pickCommand(matches[menuIndex] ?? matches[0]);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const exact = slash && matches.some((c) => c.name === slash[1]);
      if (matches.length && slash && !exact && matches[menuIndex]) {
        pickCommand(matches[menuIndex]);
        return;
      }
      submit();
    }
    if (e.key === 'Escape' && busy) store.interrupt(id);
  };

  const addFiles = async (files: File[]) => {
    const imgs = await Promise.all(files.filter((f) => f.type.startsWith('image/')).map(readImage));
    if (imgs.length) setImages((cur) => [...cur, ...imgs]);
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.some((f) => f.type.startsWith('image/'))) {
      e.preventDefault();
      addFiles(files);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    addFiles(Array.from(e.dataTransfer.files));
  };

  const changeFolder = async () => {
    const dir = await store.pickDirectory(c.cwd);
    if (dir) store.updateSettings(id, { cwd: dir });
  };

  return (
    <div className="composer" onDrop={onDrop} onDragOver={(e) => e.preventDefault()}>
      {matches.length > 0 && (
        <div className="slash-menu">
          {matches.map((cmd, i) => (
            <button key={cmd.name} className={i === menuIndex ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pickCommand(cmd)}>
              <span className="slash-name">/{cmd.name}</span>
              <span className="slash-desc">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className="attachments">
          {images.map((img, i) => (
            <div key={i} className="thumb">
              <img src={`data:${img.mediaType};base64,${img.data}`} alt="" />
              <button onClick={() => setImages(images.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        rows={1}
        value={text}
        placeholder={suggestion || (busy ? 'Claude travaille… Vous pouvez ajouter un message.' : 'Écrivez à Claude…  ( / pour les commandes )')}
        onChange={(e) => {
          setText(e.target.value);
          setMenuIndex(0);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
      {suggestion && (
        <span className="suggest-hint" title="Tab pour accepter, Échap pour cacher">
          Tab
        </span>
      )}
      <div className="composer-bar">
        <button
          className="chip"
          onClick={changeFolder}
          disabled={!st.draft}
          title={st.draft ? 'Changer le dossier de travail' : `Dossier de travail : ${c.cwd}`}
        >
          ▤ {shortPath(c.cwd, info?.home) || '…'}
        </button>
        <div className="spacer" />
        <select
          className="chip"
          value={shownMode}
          onChange={(e) => store.updateSettings(id, { permissionMode: (e.target.value === cliMode ? 'cli' : e.target.value) as PermissionMode })}
          title="Mode de permission"
        >
          {MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <select
          className="chip"
          value={shownModel}
          onChange={(e) => store.updateSettings(id, { model: e.target.value === cliModel?.value ? 'default' : e.target.value })}
          title={runModel?.description}
        >
          {modelOptions.map((m) => (
            <option key={m.value} value={m.value}>
              {m.displayName}
            </option>
          ))}
        </select>
        {/* Without an effort setting or choice, the CLI picks the effort and does not tell which, so the menu is hidden. */}
        {shownEffort && (
          <select className="chip" value={shownEffort} onChange={(e) => store.updateSettings(id, { effort: e.target.value === cliEffort ? '' : e.target.value })} title="Effort">
            {effortOptions.map((e) => (
              <option key={e} value={e}>
                Effort : {e}
              </option>
            ))}
          </select>
        )}
        {busy && !text.trim() ? (
          <button className="send stop" onClick={() => store.interrupt(id)} title="Arrêter (Échap)">
            ■
          </button>
        ) : (
          <button className="send" onClick={submit} disabled={!text.trim() && !images.length} title="Envoyer (Entrée)">
            ↑
          </button>
        )}
      </div>
    </div>
  );
}
