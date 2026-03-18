import { useRef, useCallback, useState, type KeyboardEvent, type ChangeEvent } from 'react'
import type { ChatMode } from '../api/chat'

interface ChatInputProps {
  disabled: boolean
  mode: ChatMode
  onModeChange: (mode: ChatMode) => void
  onSend: (message: string, mode: ChatMode) => void
}

export function ChatInput({ disabled, mode, onModeChange, onSend }: ChatInputProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [hasText, setHasText] = useState(false)

  const handleSend = useCallback(() => {
    const text = textareaRef.current?.value.trim()
    if (!text || disabled) return
    onSend(text, mode)
    if (textareaRef.current) {
      textareaRef.current.value = ''
      textareaRef.current.style.height = 'auto'
    }
    setHasText(false)
  }, [disabled, onSend])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
    },
    [handleSend],
  )

  const handleInput = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    const el = e.target
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    setHasText(el.value.trim().length > 0)
  }, [])

  return (
    <div className="px-4 pt-2 chat-input-safe-area shrink-0">
      <div className="max-w-[800px] mx-auto mb-1.5 flex items-center gap-1.5">
        <ChatModeButton mode="fast" active={mode === 'fast'} onClick={onModeChange} />
        <ChatModeButton mode="quality" active={mode === 'quality'} onClick={onModeChange} />
        <ChatModeButton mode="thinking" active={mode === 'thinking'} onClick={onModeChange} />
      </div>
      <div className="flex items-end gap-3 bg-bg-secondary border border-border rounded-2xl px-4 py-2.5 max-w-[800px] mx-auto transition-all duration-200 focus-within:border-accent/60 focus-within:shadow-[0_0_0_1px_rgba(88,166,255,0.15)] shadow-sm">
        <textarea
          ref={textareaRef}
          disabled={disabled}
          className="flex-1 bg-transparent text-text border-none outline-none font-sans text-[15px] leading-relaxed resize-none max-h-[200px] placeholder:text-text-muted/70 disabled:opacity-50 disabled:cursor-not-allowed py-0.5"
          placeholder={disabled ? 'Waiting for response...' : 'Message Maya...'}
          rows={1}
          onKeyDown={handleKeyDown}
          onChange={handleInput}
        />
        <button
          onClick={handleSend}
          disabled={disabled || !hasText}
          className={`flex items-center justify-center w-8 h-8 rounded-lg transition-all duration-200 shrink-0 mb-0.5 ${
            disabled
              ? 'bg-accent/60 text-white cursor-not-allowed'
              : hasText
                ? 'bg-accent text-white shadow-sm hover:bg-accent/85 scale-100'
                : 'bg-bg-tertiary text-text-muted/40 cursor-not-allowed scale-95'
          }`}
          aria-label="Send message"
        >
          {disabled ? (
            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12h14M12 5l7 7-7 7" />
            </svg>
          )}
        </button>
      </div>
      <div className="text-center mt-1.5 max-w-[800px] mx-auto">
        <span className="text-[11px] text-text-muted/40">
          Enter to send, Shift + Enter for new line
        </span>
      </div>
    </div>
  )
}

function ChatModeButton({
  mode,
  active,
  onClick,
}: {
  mode: ChatMode
  active: boolean
  onClick: (mode: ChatMode) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onClick(mode)}
      className={`px-2 py-1 rounded-md border text-[11px] capitalize transition-colors ${
        active
          ? 'border-accent bg-accent/10 text-accent'
          : 'border-border text-text-muted hover:text-text hover:border-text-muted/40'
      }`}
      title={
        mode === 'fast'
          ? 'Faster response, concise reasoning'
          : mode === 'quality'
            ? 'Balanced depth and speed'
            : 'Deeper reasoning with more analysis steps'
      }
    >
      {mode}
    </button>
  )
}
