import { useStore } from '../store';

interface HeaderProps {
  isRecording: boolean;
  onToggleRecording: () => void;
  onRefresh: () => void;
  isGenerating: boolean;
}

export default function Header({
  isRecording,
  onToggleRecording,
  onRefresh,
  isGenerating,
}: HeaderProps) {
  const { setShowSettings, exportSession, phase } = useStore();

  const handleExport = () => {
    const data = exportSession();
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `twinmind-session-${new Date().toISOString().slice(0, 19)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <header className="flex items-center justify-between px-5 py-3 border-b border-border bg-surface-raised shrink-0">
      <div className="flex items-center gap-3">
        <h1 className="text-lg font-semibold tracking-tight">
          <span className="text-accent-light">Twin</span>Mind
        </h1>
        <span className="text-xs text-gray-500 bg-surface px-2 py-0.5 rounded-full">
          Live Suggestions
        </span>
      </div>

      <div className="flex items-center gap-2">
        {/* Phase indicator */}
        {isRecording && (
          <span className="text-xs text-gray-400 bg-surface px-2 py-1 rounded">
            {phase.replace('_', ' ')}
          </span>
        )}

        {/* Refresh button */}
        <button
          onClick={onRefresh}
          disabled={isGenerating}
          className="px-3 py-1.5 text-sm rounded-lg bg-surface hover:bg-surface-overlay
                     disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          title="Refresh suggestions"
        >
          {isGenerating ? (
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-accent animate-pulse-dot" />
              Thinking...
            </span>
          ) : (
            '↻ Refresh'
          )}
        </button>

        {/* Mic toggle */}
        <button
          onClick={onToggleRecording}
          className={`px-4 py-1.5 text-sm rounded-lg font-medium transition-all ${
            isRecording
              ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30 ring-1 ring-red-500/40'
              : 'bg-accent/20 text-accent-light hover:bg-accent/30 ring-1 ring-accent/40'
          }`}
        >
          {isRecording ? (
            <span className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-red-400 animate-pulse-dot" />
              Stop
            </span>
          ) : (
            '🎙 Start'
          )}
        </button>

        {/* Export */}
        <button
          onClick={handleExport}
          className="px-3 py-1.5 text-sm rounded-lg bg-surface hover:bg-surface-overlay transition-colors"
          title="Export session"
        >
          ↓ Export
        </button>

        {/* Settings */}
        <button
          onClick={() => setShowSettings(true)}
          className="px-3 py-1.5 text-sm rounded-lg bg-surface hover:bg-surface-overlay transition-colors"
          title="Settings"
        >
          ⚙
        </button>
      </div>
    </header>
  );
}
