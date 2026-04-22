import { useState } from 'react';
import { useStore } from '../store';

export default function SettingsModal() {
  const { settings, updateSettings, setShowSettings } = useStore();
  const [local, setLocal] = useState(settings);

  const update = (key: string, value: string | number) => {
    setLocal((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = () => {
    updateSettings(local);
    setShowSettings(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="bg-surface-raised rounded-2xl w-[640px] max-h-[85vh] overflow-y-auto ring-1 ring-border shadow-2xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold">Settings</h2>
          <button
            onClick={() => setShowSettings(false)}
            className="text-gray-500 hover:text-gray-300 text-xl"
          >
            ×
          </button>
        </div>

        <div className="px-6 py-4 space-y-5">
          {/* Groq — required for transcription */}
          <Field
            label="Groq API Key"
            hint="Required for transcription · get one at console.groq.com"
          >
            <input
              type="password"
              value={local.groqApiKey}
              onChange={(e) => update('groqApiKey', e.target.value)}
              placeholder="gsk_..."
              className="input-field"
            />
          </Field>

          {/* Models */}
          <div className="grid grid-cols-2 gap-4">
            <Field label="Transcription Model">
              <input
                type="text"
                value={local.transcriptionModel}
                onChange={(e) => update('transcriptionModel', e.target.value)}
                className="input-field"
              />
            </Field>
            <Field label="Groq Suggestion / Chat Model">
              <input
                type="text"
                value={local.suggestionModel}
                onChange={(e) => update('suggestionModel', e.target.value)}
                className="input-field"
              />
            </Field>
          </div>

          {/* OpenRouter override */}
          <div className="pt-2 border-t border-border">
            <p className="text-xs font-medium text-gray-400 mb-3">
              OpenRouter override <span className="text-gray-600 font-normal">— optional; when set, all LLM calls route through OpenRouter (useful if Groq is rate-limited). Transcription always stays on Groq.</span>
            </p>
            <div className="grid grid-cols-2 gap-4">
              <Field label="OpenRouter API Key" hint="openrouter.ai/keys">
                <input
                  type="password"
                  value={local.openrouterApiKey}
                  onChange={(e) => update('openrouterApiKey', e.target.value)}
                  placeholder="sk-or-v1-..."
                  className="input-field"
                />
              </Field>
              <Field label="OpenRouter Model">
                <input
                  type="text"
                  value={local.openrouterModel}
                  onChange={(e) => update('openrouterModel', e.target.value)}
                  placeholder="openai/gpt-oss-120b"
                  className="input-field"
                />
              </Field>
            </div>
            {local.openrouterApiKey && (
              <p className="text-[11px] text-accent-light mt-2">
                ✓ LLM calls will route through OpenRouter using{' '}
                <span className="font-mono">{local.openrouterModel || 'openai/gpt-oss-120b'}</span>
              </p>
            )}
          </div>

          {/* Context windows */}
          <div className="grid grid-cols-3 gap-4">
            <Field label="Suggestion Context (chunks)">
              <input
                type="number"
                value={local.suggestionContextWindow}
                onChange={(e) =>
                  update('suggestionContextWindow', parseInt(e.target.value) || 30)
                }
                className="input-field"
                min={1}
                max={50}
              />
            </Field>
            <Field label="Detail Context (chunks)">
              <input
                type="number"
                value={local.detailContextWindow}
                onChange={(e) =>
                  update('detailContextWindow', parseInt(e.target.value) || 80)
                }
                className="input-field"
                min={1}
                max={50}
              />
            </Field>
            <Field label="Audio Chunk Interval (sec)">
              <input
                type="number"
                value={local.refreshInterval}
                onChange={(e) =>
                  update('refreshInterval', parseInt(e.target.value) || 30)
                }
                className="input-field"
                min={4}
                max={60}
              />
            </Field>
          </div>

          {/* Prompts */}
          <Field label="Live Suggestion Prompt">
            <textarea
              value={local.liveSuggestionPrompt}
              onChange={(e) => update('liveSuggestionPrompt', e.target.value)}
              className="input-field h-40 font-mono text-xs"
            />
          </Field>

          <Field label="Detail Answer Prompt (on click)">
            <textarea
              value={local.detailAnswerPrompt}
              onChange={(e) => update('detailAnswerPrompt', e.target.value)}
              className="input-field h-32 font-mono text-xs"
            />
          </Field>

          <Field label="Chat Prompt">
            <textarea
              value={local.chatPrompt}
              onChange={(e) => update('chatPrompt', e.target.value)}
              className="input-field h-32 font-mono text-xs"
            />
          </Field>
        </div>

        <div className="flex justify-end gap-3 px-6 py-4 border-t border-border">
          <button
            onClick={() => setShowSettings(false)}
            className="px-4 py-2 text-sm rounded-lg bg-surface hover:bg-surface-overlay transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            className="px-4 py-2 text-sm rounded-lg bg-accent text-white hover:bg-accent/80 transition-colors"
          >
            Save
          </button>
        </div>
      </div>

      <style>{`
        .input-field {
          width: 100%;
          background: #111118;
          border-radius: 0.5rem;
          padding: 0.5rem 0.75rem;
          font-size: 0.875rem;
          color: #e5e5f0;
          outline: none;
          border: 1px solid #2a2a3e;
          transition: border-color 0.15s;
        }
        .input-field:focus {
          border-color: #6c5ce7;
        }
        .input-field::placeholder {
          color: #555;
        }
      `}</style>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block text-xs font-medium text-gray-400 mb-1.5">
        {label}
        {hint && <span className="text-gray-600 ml-1">— {hint}</span>}
      </label>
      {children}
    </div>
  );
}
