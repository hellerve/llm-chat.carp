import { useState, useEffect, useRef, useCallback } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

function prefersDark() {
  const stored = localStorage.getItem('theme')
  if (stored) return stored === 'dark'
  return matchMedia('(prefers-color-scheme: dark)').matches
}

function useWebSocket(url, handlers) {
  const wsRef = useRef(null)
  const hRef = useRef(handlers)
  hRef.current = handlers
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    let stopped = false
    let retry = null
    let delay = 1000 // backoff: 1s, 2s, 4s ... capped at 10s, reset on open

    const connect = () => {
      const ws = new WebSocket(url)
      wsRef.current = ws
      ws.onopen = () => { delay = 1000; setConnected(true) }
      ws.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data)
          const h = hRef.current
          if (data.type === 'token') h.onToken(data.content)
          else if (data.type === 'thinking') h.onThinking(data.content)
          else if (data.type === 'done') h.onDone(data)
          else if (data.type === 'error') h.onError(data)
        } catch { /* non-JSON frame */ }
      }
      // a failed connect also fires onclose, so reconnection is handled here
      ws.onclose = () => {
        setConnected(false)
        hRef.current.onClose?.()
        if (!stopped) {
          retry = setTimeout(connect, delay)
          delay = Math.min(delay * 2, 10000)
        }
      }
    }

    connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      wsRef.current?.close()
    }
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
  const [provider, setProvider] = useState(() => localStorage.getItem('provider') || 'ollama')
  const [host, setHost] = useState(() => localStorage.getItem('host') || '')
  const [dark, setDark] = useState(prefersDark)
  const [outputTokens, setOutputTokens] = useState(0)
  const [chats, setChats] = useState([])
  const [chatId, setChatId] = useState(null)
  const [editingIndex, setEditingIndex] = useState(null)
  const [editText, setEditText] = useState('')
  const [copiedIndex, setCopiedIndex] = useState(null)
  const endRef = useRef(null)

  const t = dark ? THEMES.dark : THEMES.light
  const styles = makeStyles(t)

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
  }, [dark])
  useEffect(() => { localStorage.setItem('provider', provider) }, [provider])
  useEffect(() => { localStorage.setItem('host', host) }, [host])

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
    onError: (data) => {
      // a truncated stream still produced text, so keep it and mark it
      // rather than dropping the partial answer on the floor
      if (data.truncated) {
        setMessages(prev => updateStreaming(prev, m => {
          const msg = { role: 'assistant', content: m.content, truncated: true }
          if (m.thinking) msg.thinking = m.thinking
          return msg
        }))
        setOutputTokens(n => n + (data.output_tokens || 0))
        if (data.chat_id) setChatId(data.chat_id)
        loadChats()
      }
      setError(data.message)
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

  // send a history (already excluding any trailing assistant placeholder) to the backend
  const sendChat = (history) => {
    send({
      messages: history,
      model,
      provider,
      ...(host.trim() ? { host: host.trim() } : {}),
      ...(chatId ? { chat_id: chatId } : {})
    })
  }

  const submit = (e) => {
    e.preventDefault()
    if (!input.trim() || loading || !connected) return

    const userMsg = { role: 'user', content: input.trim() }
    const updated = [...messages, userMsg]
    setMessages([...updated, { role: 'assistant', content: '', streaming: true }])
    setInput('')
    setLoading(true)
    setError(null)
    sendChat(updated)
  }

  // drop the last assistant reply and ask the model for a fresh one
  const regenerate = () => {
    if (loading || !connected) return
    const history = [...messages]
    while (history.length && history[history.length - 1].role === 'assistant') history.pop()
    if (!history.length) return
    setMessages([...history, { role: 'assistant', content: '', streaming: true }])
    setLoading(true)
    setError(null)
    sendChat(history)
  }

  const copyMessage = (content, i) => {
    navigator.clipboard?.writeText(content)
    setCopiedIndex(i)
    setTimeout(() => setCopiedIndex(c => (c === i ? null : c)), 1200)
  }

  // fork into a new chat, keeping everything through message i; original chat untouched
  const branchFrom = (i) => {
    if (loading) return
    setMessages(messages.slice(0, i + 1))
    setChatId(null)
    setOutputTokens(0)
    setEditingIndex(null)
    setError(null)
  }

  const startEdit = (i) => {
    setEditingIndex(i)
    setEditText(messages[i].content)
  }

  const cancelEdit = () => {
    setEditingIndex(null)
    setEditText('')
  }

  // user edit re-runs from that point (drops everything after); assistant edit
  // just replaces the reply in place and keeps the rest of the thread
  const saveEdit = (i) => {
    const text = editText.trim()
    if (!text) return
    setEditingIndex(null)
    setEditText('')
    if (messages[i].role === 'assistant') {
      setMessages(messages.map((m, j) => (j === i ? { ...m, content: text } : m)))
      return
    }
    if (loading || !connected) return
    const history = [...messages.slice(0, i), { role: 'user', content: text }]
    setMessages([...history, { role: 'assistant', content: '', streaming: true }])
    setLoading(true)
    setError(null)
    sendChat(history)
  }

  const newChat = () => {
    setMessages([])
    setChatId(null)
    setOutputTokens(0)
    setEditingIndex(null)
    setError(null)
  }

  const loadChat = async (id) => {
    try {
      const data = await fetch(`/api/chats/${id}`).then(r => r.json())
      const msgs = (data.messages || []).filter(m => m.role !== 'system')
      setMessages(msgs)
      setChatId(data.id)
      setOutputTokens(0)
      setEditingIndex(null)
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
              style={{ ...styles.chatItem, background: c.id === chatId ? t.itemActive : 'transparent' }}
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
            <span style={{ ...styles.dot, background: connected ? t.ok : t.err }} />
            <select value={provider} onChange={e => setProvider(e.target.value)} style={styles.select}>
              <option value="ollama">ollama</option>
              <option value="vllm">vllm</option>
            </select>
            <input
              value={host}
              onChange={e => setHost(e.target.value)}
              style={styles.hostInput}
              placeholder={provider === 'vllm' ? 'http://host:8000' : 'http://host:11434'}
              title="LLM backend base URL — include the scheme, e.g. http://192.168.1.40:11434. Leave blank for the server default."
            />
            <input
              value={model}
              onChange={e => setModel(e.target.value)}
              style={styles.modelInput}
              placeholder="model"
            />
            <button
              onClick={() => setDark(d => !d)}
              style={styles.iconBtn}
              title={dark ? 'switch to light mode' : 'switch to dark mode'}
            >
              {dark ? '☀' : '☾'}
            </button>
          </div>
        </div>

        <div style={styles.messages}>
          {messages.length === 0 && !loading && (
            <div style={styles.empty}>send a message to start chatting</div>
          )}
          {messages.map((m, i) => {
            const isEditing = editingIndex === i
            const isLast = i === messages.length - 1
            if (isEditing) {
              return (
                <div key={i} style={{ ...styles.messageRow(m.role), maxWidth: '100%', width: '100%', alignSelf: 'stretch', alignItems: 'stretch' }}>
                  <div style={styles.editBox}>
                    <textarea
                      value={editText}
                      onChange={e => setEditText(e.target.value)}
                      style={styles.editArea}
                      rows={8}
                      autoFocus
                    />
                    <div style={styles.actions}>
                      <button
                        onClick={() => saveEdit(i)}
                        style={styles.actionBtn}
                        disabled={!editText.trim() || (m.role === 'user' && !connected)}
                      >
                        {m.role === 'user' ? 'save & submit' : 'save'}
                      </button>
                      <button onClick={cancelEdit} style={styles.actionBtn}>cancel</button>
                    </div>
                  </div>
                </div>
              )
            }
            return (
              <div key={i} style={styles.messageRow(m.role)}>
                <div style={{
                  ...styles.message,
                  background: m.role === 'user' ? t.accent : t.asstBubble,
                  color: m.role === 'user' ? t.onAccent : t.asstText,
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
                      {m.truncated && (
                        <div style={styles.truncated}>
                          cut short: the model stopped before finishing
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={styles.content}>
                      {m.content}
                      {m.streaming && <span style={styles.cursor}>|</span>}
                    </div>
                  )}
                </div>
                {!m.streaming && (
                  <div style={styles.actions}>
                    <button onClick={() => copyMessage(m.content, i)} style={styles.actionBtn}>
                      {copiedIndex === i ? 'copied' : 'copy'}
                    </button>
                    {!loading && (
                      <button onClick={() => startEdit(i)} style={styles.actionBtn}>edit</button>
                    )}
                    {m.role === 'assistant' && !loading && (
                      <button onClick={() => branchFrom(i)} style={styles.actionBtn}>branch</button>
                    )}
                    {isLast && m.role === 'assistant' && !loading && (
                      <button onClick={regenerate} style={styles.actionBtn} disabled={!connected}>
                        {'↻'} regenerate
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
          {error && (
            <div style={{ ...styles.message, alignSelf: 'center', background: t.errBubbleBg, color: t.errBubbleText }}>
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
          {' · '}powered by carp
        </div>
      </div>
    </div>
  )
}

const THEMES = {
  light: {
    bg: '#ffffff', panel: '#fafafa', border: '#e5e7eb', borderFaint: '#f0f0f0',
    text: '#111111', muted: '#9ca3af', accent: '#2563eb', onAccent: '#ffffff',
    asstBubble: '#f3f4f6', asstText: '#111111', inputBg: '#ffffff', inputBorder: '#d1d5db',
    itemActive: '#e5e7eb', thinkingBg: 'rgba(0,0,0,0.04)', deleteBtn: '#999999',
    ok: '#22c55e', err: '#ef4444', errBubbleBg: '#fef2f2', errBubbleText: '#b91c1c',
  },
  dark: {
    bg: '#0f1115', panel: '#15181e', border: '#262b33', borderFaint: '#1f242b',
    text: '#e4e4e7', muted: '#7c8493', accent: '#3b82f6', onAccent: '#ffffff',
    asstBubble: '#1c2027', asstText: '#e4e4e7', inputBg: '#1c2027', inputBorder: '#2f3540',
    itemActive: '#262b33', thinkingBg: 'rgba(255,255,255,0.06)', deleteBtn: '#6b7280',
    ok: '#22c55e', err: '#ef4444', errBubbleBg: '#3a1d1d', errBubbleText: '#fca5a5',
  },
}

function makeStyles(t) {
  return {
    layout: {
      display: 'flex', height: '100dvh', background: t.bg, color: t.text,
      fontFamily: 'system-ui, -apple-system, sans-serif',
    },
    sidebar: {
      width: 220, borderRight: `1px solid ${t.border}`, display: 'flex',
      flexDirection: 'column', background: t.panel, flexShrink: 0,
    },
    newBtn: {
      margin: 12, padding: '8px 12px', fontSize: 13, background: t.accent,
      color: t.onAccent, border: 'none', borderRadius: 6, cursor: 'pointer',
    },
    chatList: { flex: 1, overflowY: 'auto' },
    chatItem: {
      display: 'flex', alignItems: 'center', padding: '8px 12px',
      cursor: 'pointer', gap: 4, borderBottom: `1px solid ${t.borderFaint}`,
    },
    chatTitle: {
      flex: 1, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
    },
    deleteBtn: {
      border: 'none', background: 'none', color: t.deleteBtn, cursor: 'pointer',
      fontSize: 12, padding: '2px 4px', flexShrink: 0,
    },
    main: {
      flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0,
    },
    header: {
      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
      padding: '12px 16px', borderBottom: `1px solid ${t.border}`, gap: 8,
    },
    title: { fontSize: 18, fontWeight: 600, flexShrink: 0 },
    controls: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' },
    dot: { width: 8, height: 8, borderRadius: '50%', display: 'inline-block', flexShrink: 0 },
    select: {
      padding: '4px 8px', fontSize: 13, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 4,
    },
    hostInput: {
      padding: '4px 8px', fontSize: 13, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 4, width: 180,
    },
    modelInput: {
      padding: '4px 8px', fontSize: 13, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 4, width: 120,
    },
    iconBtn: {
      padding: '4px 8px', fontSize: 14, lineHeight: 1, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 4, cursor: 'pointer',
    },
    messages: {
      flex: 1, overflowY: 'auto', padding: 16,
      display: 'flex', flexDirection: 'column', gap: 12,
    },
    empty: { color: t.muted, textAlign: 'center', marginTop: 'auto', marginBottom: 'auto' },
    messageRow: (role) => ({
      display: 'flex', flexDirection: 'column', gap: 2, maxWidth: '80%',
      alignSelf: role === 'user' ? 'flex-end' : 'flex-start',
      alignItems: role === 'user' ? 'flex-end' : 'flex-start',
    }),
    message: { padding: '8px 12px', borderRadius: 12, fontSize: 14, lineHeight: 1.5 },
    role: { fontSize: 11, opacity: 0.6, marginBottom: 2 },
    content: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
    mdContent: { wordBreak: 'break-word' },
    thinking: { fontSize: 12, marginBottom: 4, borderRadius: 6, background: t.thinkingBg },
    thinkingSummary: { cursor: 'pointer', padding: '4px 8px', opacity: 0.5, fontSize: 11 },
    thinkingContent: {
      padding: '4px 8px 8px', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
      opacity: 0.6, maxHeight: 200, overflowY: 'auto',
    },
    cursor: { opacity: 0.4 },
    truncated: {
      marginTop: 6, paddingTop: 6, fontSize: 11, opacity: 0.7,
      borderTop: `1px solid ${t.errBubbleText}`, color: t.errBubbleText,
    },
    actions: { display: 'flex', gap: 8, flexWrap: 'wrap', padding: '1px 2px' },
    actionBtn: {
      border: 'none', background: 'none', color: t.muted, cursor: 'pointer',
      fontSize: 12, padding: '2px 4px',
    },
    editBox: { display: 'flex', flexDirection: 'column', gap: 6, width: '100%' },
    editArea: {
      width: '100%', boxSizing: 'border-box', padding: '8px 12px', fontSize: 14,
      fontFamily: 'inherit', lineHeight: 1.5, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 8, outline: 'none', resize: 'vertical',
    },
    inputArea: { display: 'flex', gap: 8, padding: '12px 16px', borderTop: `1px solid ${t.border}` },
    input: {
      flex: 1, padding: '10px 12px', fontSize: 14, background: t.inputBg, color: t.text,
      border: `1px solid ${t.inputBorder}`, borderRadius: 8, outline: 'none',
    },
    sendBtn: {
      padding: '10px 20px', fontSize: 14, background: t.accent, color: t.onAccent,
      border: 'none', borderRadius: 8, cursor: 'pointer',
    },
    status: {
      padding: '8px 16px', fontSize: 12, color: t.muted,
      textAlign: 'center', borderTop: `1px solid ${t.border}`,
    },
  }
}
