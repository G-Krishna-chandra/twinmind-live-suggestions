import { useEffect, useMemo, useRef } from 'react';
import { useStore } from '../store';

export default function TranscriptPanel() {
  const transcript = useStore((s) => s.transcript);
  const isRecording = useStore((s) => s.isRecording);
  const highlightedChunkIds = useStore((s) => s.highlightedChunkIds);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to latest
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcript.length]);

  // O(1) lookup set from whichever suggestion/batch is hovered.
  const highlightedIds = useMemo(
    () => (highlightedChunkIds ? new Set(highlightedChunkIds) : null),
    [highlightedChunkIds],
  );

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-border shrink-0">
        <h2 className="text-sm font-semibold text-gray-300">Transcript</h2>
        {isRecording && (
          <p className="text-xs text-gray-500 mt-0.5 flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-pulse-dot" />
            Listening
          </p>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-1.5">
        {transcript.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-gray-500 text-sm">
            <p className="text-2xl mb-2">🎙</p>
            <p>Click Start to begin recording</p>
            <p className="text-xs mt-1 text-gray-600">
              Transcript will appear here
            </p>
          </div>
        ) : (
          transcript.map((chunk, i) => {
            const prev = transcript[i - 1];
            const showTime = !prev || prev.timestamp !== chunk.timestamp;
            const isHighlighted = highlightedIds?.has(chunk.id) ?? false;
            const dimmed = highlightedIds !== null && !isHighlighted;

            return (
              <div
                key={chunk.id}
                data-chunk-id={chunk.id}
                className={`animate-fade-in transition-all duration-200 ${
                  isHighlighted
                    ? 'border-l-2 border-accent pl-2 -ml-2 bg-accent/5 rounded-r'
                    : 'border-l-2 border-transparent pl-2 -ml-2'
                } ${dimmed ? 'opacity-40' : 'opacity-100'}`}
              >
                {showTime && (
                  <span className="text-[10px] text-gray-600 font-mono block mt-2 mb-0.5">
                    {new Date(chunk.timestamp).toLocaleTimeString()}
                  </span>
                )}
                <p className="text-sm text-gray-200 leading-relaxed">
                  {chunk.text}
                </p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
