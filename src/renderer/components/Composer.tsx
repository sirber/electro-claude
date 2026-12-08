import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import type { CliDefaults, CommandInfo, ImageAttachment, ModelInfo, PermissionMode } from '../../shared/types';
import { store, useApp } from '../store';

const MODES: { value: PermissionMode; label: string }[] = [
  { value: 'cli', label: 'Défaut du CLI' },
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

  if (!st) return null;
  const c = st.conv;
  const busy = st.turns > 0;
  const models: ModelInfo[] = info?.models?.length ? info.models : [{ value: 'default', displayName: 'Par défaut' }];
  const model = models.find((m) => m.value === c.model);
  const efforts = model?.supportedEffortLevels ? ['', ...model.supportedEffortLevels] : EFFORTS;

  // Labels for the "same as the CLI" choices show the value that the CLI uses.
  const cliModel = cli?.model
    ? (models.find((m) => m.value === cli.model) ?? models.find((m) => m.resolvedModel === cli.model))
    : models.find((m) => m.value === 'default');
  const cliModelName =
    (cliModel && models.find((m) => m.value !== 'default' && m.resolvedModel === cliModel.resolvedModel)?.displayName) ??
    cliModel?.displayName ??
    cli?.model;
  const runModel = c.model === 'default' ? cliModel : model;
  const cliEffort = (runModel?.resolvedModel && cli?.effortByModel[runModel.resolvedModel]) || cli?.effortLevel || 'auto';
  // The CLI default shows only the value it resolves to. In the open menu, a group heading marks it.
  const cliModeLabel = (cli && MODES.find((m) => m.value === cli.permissionMode)?.label) ?? cli?.permissionMode ?? 'Défaut du CLI';
  const cliModelLabel = cliModelName ?? 'Défaut du CLI';
  const cliEffortLabel = `Effort : ${cliEffort}`;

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
        placeholder={busy ? 'Claude travaille… Vous pouvez ajouter un message.' : 'Écrivez à Claude…  ( / pour les commandes )'}
        onChange={(e) => {
          setText(e.target.value);
          setMenuIndex(0);
        }}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
      />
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
          value={c.permissionMode}
          onChange={(e) => store.updateSettings(id, { permissionMode: e.target.value as PermissionMode })}
          title={c.permissionMode === 'cli' ? 'Mode de permission : défaut du CLI' : 'Mode de permission'}
        >
          <optgroup label="Défaut du CLI">
            <option value="cli">{cliModeLabel}</option>
          </optgroup>
          <optgroup label="Autres">
            {MODES.filter((m) => m.value !== 'cli').map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </optgroup>
        </select>
        <select className="chip" value={c.effort} onChange={(e) => store.updateSettings(id, { effort: e.target.value })} title={c.effort ? 'Effort' : 'Effort : défaut du CLI'}>
          <optgroup label="Défaut du CLI">
            <option value="">{cliEffortLabel}</option>
          </optgroup>
          <optgroup label="Autres">
            {efforts
              .filter((e) => e)
              .map((e) => (
                <option key={e} value={e}>
                  Effort : {e}
                </option>
              ))}
          </optgroup>
        </select>
        <select className="chip" value={c.model} onChange={(e) => store.updateSettings(id, { model: e.target.value })} title={c.model === 'default' ? 'Modèle : défaut du CLI' : model?.description}>
          <optgroup label="Défaut du CLI">
            <option value="default">{cliModelLabel}</option>
          </optgroup>
          <optgroup label="Autres">
            {models
              .filter((m) => m.value !== 'default')
              .map((m) => (
                <option key={m.value} value={m.value}>
                  {m.displayName}
                </option>
              ))}
          </optgroup>
        </select>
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
