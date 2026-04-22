import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { sendChatMessage } from '../groq';
import ChatMessage from './ChatMessage';

export default function ChatPanel() {
  const chatMessages = useStore((s) => s.chatMessages);
  const addChatMessage = useStore((s) => s.addChatMessage);
  const updateChatMessage = useStore((s) => s.updateChatMessage);
  const finishStreaming = useStore((s) => s.finishStreaming);
  const settings = useStore((s) => s.settings);
  const [input, setInput] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatMessages.length, chatMessages[chatMessages.length - 1]?.content]);

  const handleSend = async () => {
    const question = input.trim();
    if (!question || !settings.groqApiKey) return;

    setInput('');

    addChatMessage({
      id: crypto.randomUUID(),
      role: 'user',
      content: question,
      timestamp: Date.now(),
    });

    const responseId = crypto.randomUUID();
    addChatMessage({
      id: responseId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      isStreaming: true,
    });

    try {
      const contextChunks = useStore.getState().transcript.slice(-settings.detailContextWindow);
      const transcript = contextChunks.map((c) => c.text).join('\n\n');
      const history = useStore
        .getState()
        .chatMessages.filter((m) => !m.isStreaming)
        .slice(-10)
        .map((m) => ({ role: m.role, content: m.content }));

      await sendChatMessage(question, transcript, history, (accumulated) => {
        updateChatMessage(responseId, accumulated);
      });
    } catch {
      updateChatMessage(responseId, 'Something went wrong. Please try again.');
    } finally {
      finishStreaming(responseId);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="flex flex-col h-full">
      <div className="px-4 py-3 border-b border-border shrink-0">
        <h2 className="text-sm font-semibold text-gray-300">Chat</h2>
        <p className="text-xs text-gray-500 mt-0.5">
          Click a suggestion or ask a question
        </p>
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {chatMessages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-gray-500 text-sm">
            <p className="text-2xl mb-2">💬</p>
            <p>Chat will appear here</p>
            <p className="text-xs mt-1 text-gray-600">
              Click a suggestion for detailed answers
            </p>
          </div>
        ) : (
          chatMessages.map((msg) => <ChatMessage key={msg.id} message={msg} />)
        )}
        <div ref={bottomRef} />
      </div>

      <div className="px-4 py-3 border-t border-border shrink-0">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask a question about the meeting..."
            className="flex-1 bg-surface rounded-lg px-3 py-2 text-sm text-gray-200
                       placeholder-gray-600 outline-none ring-1 ring-border
                       focus:ring-accent/50 transition-all"
          />
          <button
            onClick={handleSend}
            disabled={!input.trim()}
            className="px-4 py-2 text-sm rounded-lg bg-accent/20 text-accent-light
                       hover:bg-accent/30 disabled:opacity-30 disabled:cursor-not-allowed
                       transition-colors ring-1 ring-accent/30"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
