import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatMessage as ChatMsg } from '../types';

interface ChatMessageProps {
  message: ChatMsg;
}

export default function ChatMessage({ message }: ChatMessageProps) {
  const isUser = message.role === 'user';

  return (
    <div className={`animate-fade-in ${isUser ? 'flex justify-end' : ''}`}>
      <div
        className={`max-w-[90%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed ${
          isUser
            ? 'bg-accent/20 text-accent-light rounded-br-sm'
            : 'bg-surface-raised text-gray-200 rounded-bl-sm ring-1 ring-border'
        }`}
      >
        {message.isStreaming && !message.content ? (
          <span className="flex items-center gap-1 text-gray-400">
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse-dot" />
            <span
              className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse-dot"
              style={{ animationDelay: '0.3s' }}
            />
            <span
              className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse-dot"
              style={{ animationDelay: '0.6s' }}
            />
          </span>
        ) : isUser ? (
          <div className="whitespace-pre-wrap">{message.content}</div>
        ) : (
          <div className="markdown-body">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
          </div>
        )}
      </div>
      <span className="text-[9px] text-gray-600 mt-0.5 block">
        {new Date(message.timestamp).toLocaleTimeString()}
      </span>
    </div>
  );
}
