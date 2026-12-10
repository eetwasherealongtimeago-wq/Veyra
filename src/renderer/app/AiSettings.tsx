/** Settings, AI: where models live, how much space they take, and downloading or deleting each one. */
import { useEffect, useState } from 'react';
import { AI_MODELS, AI_RUNTIME, FEATURE_LABEL, type AiFeature, type AiModel, type AiModelState, type AiStatus } from '@shared/ai';
import { useSettings, setSettings } from '../state/settings';
import { toast } from '../state/editor';
import { aiStatus, onAiStatus, mb, probeAiDevice, stopWorker, aiDevice } from '../services/ai';
import { Button, NumberField, Segmented } from '../ui/controls';

const TIER: Record<AiModel['tier'], string> = { light: 'Runs well on any computer', standard: 'Slower without a GPU', heavy: 'Needs a GPU to be practical' };

export function AiTab() {
  const [st, setSt] = useState<AiStatus | null>(null);
  const [device, setDevice] = useState(aiDevice);
  const [probing, setProbing] = useState(false);
  const s = useSettings();
  useEffect(() => {
    void aiStatus(true).then(setSt);
    return onAiStatus(setSt);
  }, []);
  if (!st) return <div className="muted">Loading…</div>;
  const used = st.runtime.bytes + st.models.reduce((a, m) => a + m.bytes, 0);
  const installed = st.models.filter((m) => m.installed).length;
  const features = [...new Set(AI_MODELS.flatMap((m) => m.features))] as AiFeature[];
  const stateOf = (id: string) => (id === 'runtime' ? st.runtime : st.models.find((m) => m.id === id)!);
  return (
    <div className="ai-settings">
      <div className="form">
        <label>Storage</label>
        <div>
          <div className="form-inline">
            <span className="tnum grow">
              {used ? `${mb(used)} in ${installed} ${installed === 1 ? 'model' : 'models'}${st.runtime.installed ? ' plus the AI engine' : ''}` : 'No models downloaded'}
            </span>
            <Button small variant="ghost" onClick={() => void window.veyra.app.showItemInFolder(st.dir)}>
              Show folder
            </Button>
          </div>
          <p className="form-help">
            Models download the first time a feature needs them, or here. Video and photo mode share them. <span className="dlg-path">{st.dir}</span>
          </p>
        </div>
        <label>Processor</label>
        <div>
          <div className="form-inline">
            <Segmented
              value={s.aiDevice}
              onChange={(v) => {
                setSettings({ aiDevice: v });
                stopWorker();
                setDevice(null);
              }}
              options={[
                { value: 'auto', label: 'Automatic' },
                { value: 'gpu', label: 'GPU' },
                { value: 'cpu', label: 'CPU' },
              ]}
            />
            {device ? (
              <span className="muted">Using {device.device === 'webgpu' ? `the GPU${device.adapter ? ` (${device.adapter})` : ''}` : 'the CPU'}</span>
            ) : (
              st.runtime.installed && (
                <Button
                  small
                  variant="ghost"
                  disabled={probing}
                  onClick={async () => {
                    setProbing(true);
                    try {
                      setDevice(await probeAiDevice());
                    } catch (e) {
                      toast(`Couldn't start the AI engine: ${(e as Error).message}`, 'error');
                    } finally {
                      setProbing(false);
                    }
                  }}
                >
                  {probing ? 'Checking…' : 'Check'}
                </Button>
              )
            )}
          </div>
          <p className="form-help">Automatic uses the GPU through WebGPU when it's available and falls back to the CPU. Choose CPU if a model gives wrong results on your graphics driver.</p>
        </div>
        <label>Memory</label>
        <div>
          <div className="form-inline">
            <span className="muted">Free loaded models after</span>
            <NumberField value={s.aiUnloadMin} min={0} max={120} unit=" min" gesture={false} width={70} onChange={(v) => setSettings({ aiUnloadMin: Math.round(v) })} />
            <span className="muted">without AI use</span>
            <span className="grow" />
            <Button
              small
              variant="ghost"
              onClick={() => {
                stopWorker();
                setDevice(null);
                toast('AI models unloaded from memory');
              }}
            >
              Free now
            </Button>
          </div>
          <p className="form-help">Models load into memory only while a feature uses them. 0 keeps them loaded until Veyra quits.</p>
        </div>
      </div>

      <div className="ai-models">
        <ModelRow name={AI_RUNTIME.name} summary="Runs every model below. Downloaded once, the first time you use AI." meta={`ONNX Runtime ${AI_RUNTIME.version.split('-')[0]}, MIT`} size={AI_RUNTIME.size} downloadSize={AI_RUNTIME.downloadSize} state={st.runtime} id="runtime" />
        {features.map((f) => (
          <section key={f}>
            <h4>{FEATURE_LABEL[f]}</h4>
            {AI_MODELS.filter((m) => m.features[0] === f).map((m) => (
              <ModelRow key={m.id} id={m.id} name={m.name} summary={m.summary} meta={`${TIER[m.tier]}, ${m.license}`} size={m.size} state={stateOf(m.id)} />
            ))}
          </section>
        ))}
      </div>

      <div className="form-inline ai-actions">
        <Button
          small
          variant="danger"
          disabled={!used}
          onClick={async () => {
            const r = await window.veyra.dialog.message({ type: 'warning', message: `Delete all AI models (${mb(used)})?`, detail: 'Features download what they need again when you next use them.', buttons: ['Delete all', 'Cancel'], defaultId: 1, cancelId: 1 });
            if (r !== 0) return;
            stopWorker();
            await window.veyra.ai.removeAll();
            toast('AI models deleted');
          }}
        >
          Delete all models
        </Button>
        <Button
          small
          variant="ghost"
          disabled={!st.cacheBytes}
          onClick={async () => {
            await window.veyra.ai.clearCache();
            toast('AI caches cleared');
          }}
        >
          Clear AI caches{st.cacheBytes ? ` (${mb(st.cacheBytes)})` : ''}
        </Button>
        <span className="muted">Caches hold masks and previews that are rebuilt when needed.</span>
      </div>
    </div>
  );
}

function ModelRow({ id, name, summary, meta, size, downloadSize = size, state }: { id: AiModel['id'] | 'runtime'; name: string; summary: string; meta: string; size: number; downloadSize?: number; state: AiModelState }) {
  const d = state.downloading;
  return (
    <div className="ai-model" data-model={id}>
      <div className="grow">
        <div className="ai-model-name">
          {name} <span className="muted tnum">{mb(size)}</span>
        </div>
        <div className="ai-model-sum">{summary}</div>
        <div className="ai-model-meta">{meta}</div>
        {state.error && !d && <div className="error ai-model-err">{state.error}</div>}
      </div>
      {d ? (
        <>
          <span className="sb-progress" title={`${Math.round((d.received / Math.max(1, d.total)) * 100)}%`}>
            <i style={{ width: `${(d.received / Math.max(1, d.total)) * 100}%` }} />
          </span>
          <span className="muted tnum ai-pct">{Math.round((d.received / Math.max(1, d.total)) * 100)}%</span>
          <Button small variant="ghost" onClick={() => void window.veyra.ai.cancel(id)}>
            Cancel
          </Button>
        </>
      ) : state.installed ? (
        <>
          <span className="muted">Downloaded</span>
          <Button
            small
            variant="ghost"
            onClick={async () => {
              stopWorker();
              await window.veyra.ai.remove(id);
            }}
          >
            Delete
          </Button>
        </>
      ) : (
        <Button
          small
          onClick={async () => {
            const r = await window.veyra.ai.download(id);
            if (!r.installed && r.error && r.error !== 'Download cancelled') toast(`Couldn't download ${name}: ${r.error}. Check the connection and try again.`, 'error');
          }}
        >
          {state.bytes > 0 ? `Resume (${mb(downloadSize - state.bytes)} left)` : 'Download'}
        </Button>
      )}
    </div>
  );
}
