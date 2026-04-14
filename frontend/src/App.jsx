import { useState, useEffect, useRef, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const SYSTEM_PROMPT = 'You are a helpful assistant. Be concise.'

function useWebSocket(url, handlers) {
  const wsRef = useRef(null)
  const hRef = useRef(handlers)
  hRef.current = handlers
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    const ws = new WebSocket(url)
    wsRef.current = ws
    ws.onopen = () => setConnected(true)
    ws.onclose = () => { setConnected(false); hRef.current.onClose?.() }
    ws.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data)
        const h = hRef.current
        if (data.type === 'token') h.onToken(data.content)
        else if (data.type === 'thinking') h.onThinking(data.content)
        else if (data.type === 'done') h.onDone(data)
        else if (data.type === 'error') h.onError(data.message)
      } catch { /* non-JSON frame */ }
    }
    return () => ws.close()
  }, [url])

  const send = useCallback((data) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data))
  }, [])

  return { send, connected }
}

function updateStreaming(prev, fn) {
  const last = prev[prev.length - 1]
  if (last?.role === 'assistant' && last.streaming) {
    return [...prev.slice(0, -1), fn(last)]
  }
  return prev
}

export default function App() {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [model, setModel] = useState('gpt-oss:20b')
  const [outputTokens, setOutputTokens] = useState(0)
  const [chats, setChats] = useState([])
  const [chatId, setChatId] = useState(null)
  const endRef = useRef(null)

  const loadChats = () =>
    fetch('/api/chats').then(r => r.json()).then(setChats).catch(() => {})

  useEffect(() => { loadChats() }, [])

  const { send, connected } = useWebSocket(`ws://${location.host}/ws/chat`, {
    onToken: (content) => {
      setMessages(prev => updateStreaming(prev, m => ({ ...m, content: m.content + content })))
    },
    onThinking: (content) => {
      setMessages(prev => updateStreaming(prev, m => ({ ...m, thinking: (m.thinking || '') + content })))
    },
    onDone: (data) => {
      setMessages(prev => updateStreaming(prev, m => {
        const msg = { role: 'assistant', content: m.content }
        if (m.thinking) msg.thinking = m.thinking
        return msg
      }))
      setOutputTokens(n => n + (data.output_tokens || 0))
      if (data.chat_id) setChatId(data.chat_id)
      setLoading(false)
      loadChats()
    },
    onError: (msg) => {
      setError(msg)
      setLoading(false)
    },
    onClose: () => {
      if (loading) {
        setError('connection lost')
        setLoading(false)
      }
    }
  })

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, loading])

  const submit = (e) => {
    e.preventDefault()
    if (!input.trim() || loading || !connected) return

    const userMsg = { role: 'user', content: input.trim() }
    const updated = [...messages, userMsg]
    setMessages([...updated, { role: 'assistant', content: '', streaming: true }])
    setInput('')
    setLoading(true)
    setError(null)

    send({
      messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...updated],
      model,
      ...(chatId ? { chat_id: chatId } : {})
    })
  }

  const newChat = () => {
    setMessages([])
    setChatId(null)
    setOutputTokens(0)
    setError(null)
  }

  const loadChat = async (id) => {
    try {
      const data = await fetch(`/api/chats/${id}`).then(r => r.json())
      const msgs = (data.messages || []).filter(m => m.role !== 'system')
      setMessages(msgs)
      setChatId(data.id)
      setOutputTokens(0)
      setError(null)
    } catch {
      setError('failed to load chat')
    }
  }

  const deleteChat = async (id, e) => {
    e.stopPropagation()
    await fetch(`/api/chats/${id}`, { method: 'DELETE' })
    if (chatId === id) newChat()
    loadChats()
  }

  return (
    <div style={styles.layout}>
      <div style={styles.sidebar}>
        <button onClick={newChat} style={styles.newBtn}>new chat</button>
        <div style={styles.chatList}>
          {chats.map(c => (
            <div
              key={c.id}
              onClick={() => loadChat(c.id)}
              style={{ ...styles.chatItem, background: c.id === chatId ? '#e5e7eb' : 'transparent' }}
            >
              <span style={styles.chatTitle}>{c.title}</span>
              <button onClick={(e) => deleteChat(c.id, e)} style={styles.deleteBtn}>x</button>
            </div>
          ))}
        </div>
      </div>

      <div style={styles.main}>
        <div style={styles.header}>
          <span style={styles.title}>carp chat</span>
          <div style={styles.controls}>
            <span style={{ ...styles.dot, background: connected ? '#22c55e' : '#ef4444' }} />
            <input
              value={model}
              onChange={e => setModel(e.target.value)}
              style={styles.modelInput}
              placeholder="model"
            />
          </div>
        </div>

        <div style={styles.messages}>
          {messages.length === 0 && !loading && (
            <div style={styles.empty}>send a message to start chatting</div>
          )}
          {messages.map((m, i) => (
            <div key={i} style={{
              ...styles.message,
              alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
              background: m.role === 'user' ? '#2563eb' : '#f3f4f6',
              color: m.role === 'user' ? '#fff' : '#111',
            }}>
              <div style={styles.role}>{m.role}</div>
              {m.thinking && (
                <details style={styles.thinking}>
                  <summary style={styles.thinkingSummary}>thinking</summary>
                  <div style={styles.thinkingContent}>{m.thinking}</div>
                </details>
              )}
              {m.role === 'assistant' ? (
                <div className="md" style={styles.mdContent}>
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                  {m.streaming && <span style={styles.cursor}>|</span>}
                </div>
              ) : (
                <div style={styles.content}>
                  {m.content}
                  {m.streaming && <span style={styles.cursor}>|</span>}
                </div>
              )}
            </div>
          ))}
          {error && (
            <div style={{ ...styles.message, alignSelf: 'center', background: '#fef2f2', color: '#b91c1c' }}>
              {error}
            </div>
          )}
          <div ref={endRef} />
        </div>

        <form onSubmit={submit} style={styles.inputArea}>
          <input
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={connected ? 'type a message...' : 'connecting...'}
            style={styles.input}
            disabled={loading || !connected}
            autoFocus
          />
          <button type="submit" style={styles.sendBtn} disabled={loading || !input.trim() || !connected}>
            send
          </button>
        </form>

        <div style={styles.status}>
          {outputTokens > 0 ? `${outputTokens} output tokens` : 'no tokens used yet'}
          {' \u00b7 '}powered by carp
        </div>
      </div>
    </div>
  )
}

const styles = {
  layout: {
    display: 'flex', height: '100dvh',
    fontFamily: 'system-ui, -apple-system, sans-serif',
  },
  sidebar: {
    width: 220, borderRight: '1px solid #e5e7eb', display: 'flex',
    flexDirection: 'column', background: '#fafafa', flexShrink: 0,
  },
  newBtn: {
    margin: 12, padding: '8px 12px', fontSize: 13, background: '#2563eb',
    color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer',
  },
  chatList: { flex: 1, overflowY: 'auto' },
  chatItem: {
    display: 'flex', alignItems: 'center', padding: '8px 12px',
    cursor: 'pointer', gap: 4, borderBottom: '1px solid #f0f0f0',
  },
  chatTitle: {
    flex: 1, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  deleteBtn: {
    border: 'none', background: 'none', color: '#999', cursor: 'pointer',
    fontSize: 12, padding: '2px 4px', flexShrink: 0,
  },
  main: {
    flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0,
  },
  header: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
    padding: '12px 16px', borderBottom: '1px solid #e5e7eb',
  },
  title: { fontSize: 18, fontWeight: 600 },
  controls: { display: 'flex', gap: 8, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: '50%', display: 'inline-block' },
  modelInput: {
    padding: '4px 8px', fontSize: 13,
    border: '1px solid #d1d5db', borderRadius: 4, width: 120,
  },
  messages: {
    flex: 1, overflowY: 'auto', padding: 16,
    display: 'flex', flexDirection: 'column', gap: 12,
  },
  empty: { color: '#9ca3af', textAlign: 'center', marginTop: 'auto', marginBottom: 'auto' },
  message: { maxWidth: '80%', padding: '8px 12px', borderRadius: 12, fontSize: 14, lineHeight: 1.5 },
  role: { fontSize: 11, opacity: 0.6, marginBottom: 2 },
  content: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  mdContent: { wordBreak: 'break-word' },
  thinking: { fontSize: 12, marginBottom: 4, borderRadius: 6, background: 'rgba(0,0,0,0.04)' },
  thinkingSummary: { cursor: 'pointer', padding: '4px 8px', opacity: 0.5, fontSize: 11 },
  thinkingContent: {
    padding: '4px 8px 8px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    opacity: 0.6, maxHeight: 200, overflowY: 'auto',
  },
  cursor: { opacity: 0.4 },
  inputArea: { display: 'flex', gap: 8, padding: '12px 16px', borderTop: '1px solid #e5e7eb' },
  input: {
    flex: 1, padding: '10px 12px', fontSize: 14,
    border: '1px solid #d1d5db', borderRadius: 8, outline: 'none',
  },
  sendBtn: {
    padding: '10px 20px', fontSize: 14, background: '#2563eb', color: '#fff',
    border: 'none', borderRadius: 8, cursor: 'pointer',
  },
  status: {
    padding: '8px 16px', fontSize: 12, color: '#9ca3af',
    textAlign: 'center', borderTop: '1px solid #e5e7eb',
  },
}
