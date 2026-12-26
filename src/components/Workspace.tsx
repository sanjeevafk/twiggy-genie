'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AssistantText } from './Markdown';
import { CartIcon, CheckIcon, ChevronRight, ClockIcon, LampMark, LogoutIcon, PlusIcon, SendIcon, ShieldIcon, SparkIcon, XIcon } from './Icons';

export interface WorkspaceProfile {
  name: string | null;
  email: string;
  diet: string;
  allergens: string[];
  city: string;
  budget: number;
  address: string;
}

interface CartLine {
  item_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface CartData {
  items: CartLine[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  budget: number;
  over_budget: boolean;
}

interface TimelineEvent {
  status: string;
  at: string;
}

interface OrderData {
  order_id: string;
  status: string;
  placed_at: string;
  eta_minutes: number;
  total: number;
  items: CartLine[];
  timeline: TimelineEvent[];
}

interface Warning {
  code: string;
  message: string;
}

interface TraceTool {
  id: string;
  name: string;
  args: Record<string, unknown>;
  pending: boolean;
  ok?: boolean;
  data?: any;
}

interface UiMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  tools?: TraceTool[];
  streaming?: boolean;
}

const ACTIVE_STATUSES = new Set(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']);
const CANCELLABLE = new Set(['PLACED', 'ACCEPTED', 'PREPARING']);
const MUTATING_TOOLS = new Set(['add_to_cart', 'preview_order', 'place_order', 'cancel_order']);
const BLOCK_CODES = new Set([
  'ALLERGEN_BLOCKED',
  'DIET_BLOCKED',
  'BUDGET_EXCEEDED',
  'RESTAURANT_CLOSED',
  'ITEM_UNAVAILABLE',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
]);

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Searching restaurants',
  get_menu: 'Reading the menu',
  add_to_cart: 'Updating your cart',
  view_cart: 'Checking your cart',
  preview_order: 'Preparing your order preview',
  place_order: 'Placing your order',
  track_order: 'Checking your order',
  cancel_order: 'Cancelling your order',
};

const TOOL_ACTIVITY: Record<string, string> = {
  search_restaurants: 'Searching restaurants…',
  get_menu: 'Reading the menu…',
  add_to_cart: 'Updating your cart…',
  view_cart: 'Checking your cart…',
  preview_order: 'Preparing your order preview…',
  place_order: 'Placing your order…',
  track_order: 'Checking your order…',
  cancel_order: 'Cancelling your order…',
};

const QUICK_PROMPTS = [
  'Chicken biryani for two',
  'Something spicy under ₹300',
  'Kuch spicy aur light order karna hai',
  'What fits the time & weather right now?',
];

const LABEL_OVERRIDES: Record<string, string> = { nonveg: 'Non-veg', tree_nut: 'Tree nuts' };

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
    .replace(/\bNonveg\b/g, 'Non-veg')
    .replace(/\bTree Nut\b/g, 'Tree Nuts');
}

function shortArgs(args: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    const val = typeof v === 'object' ? JSON.stringify(v) : String(v);
    parts.push(`${k}=${val.length > 26 ? val.slice(0, 24) + '…' : val}`);
  }
  return parts.join(' ');
}

function errorMessageOf(tool: TraceTool): string {
  if (tool.ok !== false) return '';
  const d = tool.data;
  return d?.error?.message ?? d?.message ?? 'That step was blocked.';
}

function TraceBlock({ tools, streaming }: { tools: TraceTool[]; streaming?: boolean }) {
  const [open, setOpen] = useState(Boolean(streaming));
  const wasStreaming = useRef(Boolean(streaming));
  useEffect(() => {
    if (streaming) {
      setOpen(true);
    } else if (wasStreaming.current) {
      setOpen(false);
    }
    wasStreaming.current = Boolean(streaming);
  }, [streaming]);

  if (tools.length === 0) return null;
  const names = Array.from(new Set(tools.map((t) => t.name)));
  const errors = tools.filter((t) => t.ok === false).length;
  return (
    <details className="trace" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        <ShieldIcon size={14} />
        {streaming ? 'Working on it' : `${tools.length} guardrailed tool ${tools.length === 1 ? 'step' : 'steps'}`}
        {errors > 0 ? ` · ${errors} blocked` : ''}
        <span style={{ color: '#8b7b65', fontWeight: 500 }}>· {names.slice(0, 3).join(', ')}{names.length > 3 ? '…' : ''}</span>
        <ChevronRight size={13} className="chev" />
      </summary>
      <div className="trace-body">
        {tools.map((t) => (
          <div key={t.id} className={`trace-step ${t.pending ? 'pending' : t.ok === false ? 'err' : 'ok'}`}>
            <span className="t-state">{t.pending ? '●' : t.ok === false ? '×' : '✓'}</span>
            <span style={{ minWidth: 0 }}>
              <span className="t-name">{t.name}</span> {Object.keys(t.args ?? {}).length > 0 && <span className="t-args">{shortArgs(t.args)}</span>}
              {t.ok === false && <div className="t-msg">{errorMessageOf(t)}</div>}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
}

function OrderTimeline({ order }: { order: OrderData }) {
  const cancelled = order.status === 'CANCELLED' || order.timeline.some((e) => e.status === 'CANCELLED');
  const done = new Set(order.timeline.map((e) => e.status));
  const steps = cancelled ? [...order.timeline.map((e) => e.status)] : ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
  const unique = Array.from(new Set(steps));
  return (
    <div className="timeline" aria-label="Order progress">
      {unique.map((s, i) => (
        <span key={s} style={{ display: 'inline-flex', alignItems: 'center' }}>
          {i > 0 && <span className="tl-sep" />}
          <span className={`tl-step ${s === 'CANCELLED' ? 'cancelled' : done.has(s) ? 'done' : ''}`}>
            <span className="tl-dot" />
            {titleCase(s).replace('Out For Delivery', 'On the way')}
          </span>
        </span>
      ))}
    </div>
  );
}

export function Workspace({
  initialProfile,
  initialCart,
  initialOrders,
}: {
  initialProfile: WorkspaceProfile;
  initialCart: CartData;
  initialOrders: OrderData[];
}) {
  const [profile] = useState(initialProfile);
  const [cart, setCart] = useState<CartData>(initialCart);
  const [orders, setOrders] = useState<OrderData[]>(initialOrders);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [warnings, setWarnings] = useState<Warning[]>([]);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [voiceOut, setVoiceOut] = useState(false);
  const [voiceSupported, setVoiceSupported] = useState(false);
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [groupLink, setGroupLink] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const loadedRef = useRef(false);
  const lastOrderStatusRef = useRef<Map<string, string>>(new Map());
  const voiceOutRef = useRef(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    voiceOutRef.current = voiceOut;
  }, [voiceOut]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    setVoiceSupported(Boolean(SR));
  }, []);

  const refreshData = useCallback(async () => {
    try {
      const [cartRes, ordersRes] = await Promise.all([fetch('/api/cart', { cache: 'no-store' }), fetch('/api/orders', { cache: 'no-store' })]);
      if (cartRes.status === 401 || ordersRes.status === 401) {
        window.location.href = '/login';
        return;
      }
      if (cartRes.ok) setCart((await cartRes.json()) as CartData);
      if (ordersRes.ok) {
        const data = (await ordersRes.json()) as { orders: OrderData[] };
        setOrders(data.orders ?? []);
      }
    } catch {
      /* transient network issue: keep the last known cart */
    }
  }, []);

  // Restore the text transcript of the current conversation (full context lives on the server).
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    const saved = typeof window !== 'undefined' ? window.sessionStorage.getItem('twiggy_conversation_id') : null;
    if (!saved) return;
    (async () => {
      try {
        const res = await fetch(`/api/chat?conversation_id=${encodeURIComponent(saved)}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { conversation_id: string | null; messages: Array<{ role: string; content: string }> };
        if (data.conversation_id && Array.isArray(data.messages) && data.messages.length > 0) {
          setConversationId(data.conversation_id);
          setMessages(
            data.messages.map((m, i) => ({
              id: `restored-${i}`,
              role: m.role === 'user' ? 'user' : 'assistant',
              text: m.content,
            })),
          );
        } else {
          window.sessionStorage.removeItem('twiggy_conversation_id');
        }
      } catch {
        /* ignore restore errors */
      }
    })();
  }, []);

  // G3: Live order tracking pushed into chat via Server-Sent Events (SSE).
  const activeOrderId = orders.find((o) => ACTIVE_STATUSES.has(o.status))?.order_id ?? null;
  useEffect(() => {
    if (!activeOrderId || typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/orders/${activeOrderId}/stream`);
    es.addEventListener('status', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { order_id: string; status: string; eta_minutes: number; timeline: TimelineEvent[] };
        const prev = lastOrderStatusRef.current.get(data.order_id);
        lastOrderStatusRef.current.set(data.order_id, data.status);
        setOrders((cur) =>
          cur.map((o) => (o.order_id === data.order_id ? { ...o, status: data.status, eta_minutes: data.eta_minutes, timeline: data.timeline } : o)),
        );
        if (prev && prev !== data.status) {
          const label = titleCase(data.status).replace('Out For Delivery', 'Out for delivery');
          const text = `Live update for order #${data.order_id.slice(0, 8)}: **${label}**${ACTIVE_STATUSES.has(data.status) ? ` (ETA ${data.eta_minutes} min)` : ''}.`;
          setMessages((cur) => [...cur, { id: `live-${data.order_id}-${data.status}`, role: 'assistant', text }]);
        }
      } catch {
        /* ignore malformed SSE event */
      }
    });
    es.addEventListener('tick', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { order_id: string; status: string; eta_minutes: number; timeline: TimelineEvent[] };
        setOrders((cur) =>
          cur.map((o) => (o.order_id === data.order_id ? { ...o, status: data.status, eta_minutes: data.eta_minutes, timeline: data.timeline } : o)),
        );
      } catch {
        /* ignore malformed tick */
      }
    });
    return () => {
      es.close();
    };
  }, [activeOrderId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, busy]);

  const applyEvent = useCallback(
    (event: any, assistantId: string) => {
      const patch = (fn: (m: UiMessage) => UiMessage) => setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));
      switch (event.type) {
        case 'conversation':
          if (typeof event.conversation_id === 'string') {
            setConversationId(event.conversation_id);
            try {
              window.sessionStorage.setItem('twiggy_conversation_id', event.conversation_id);
            } catch {
              /* storage might be blocked */
            }
          }
          break;
        case 'tool_call':
          patch((m) => ({
            ...m,
            tools: [...(m.tools ?? []), { id: event.id, name: event.name, args: event.args ?? {}, pending: true }],
          }));
          break;
        case 'tool_result': {
          patch((m) => ({
            ...m,
            tools: (m.tools ?? []).map((t) => (t.id === event.id ? { ...t, pending: false, ok: event.ok, data: event.data } : t)),
          }));
          if ((event.name === 'add_to_cart' || event.name === 'preview_order') && event.ok) {
            const d = event.data ?? {};
            const next: Warning[] = Array.isArray(d.warnings) ? [...d.warnings] : [];
            if (Array.isArray(d.blocked_reasons)) {
              for (const code of d.blocked_reasons) {
                if (!next.some((w) => w.code === code)) next.push({ code, message: `${titleCase(code)}: this cart cannot be ordered as it stands.` });
              }
            }
            if (event.name === 'preview_order') setWarnings(next);
            else setWarnings(next);
          }
          if (MUTATING_TOOLS.has(event.name)) {
            void refreshData();
          }
          break;
        }
        case 'text':
          if (typeof event.text === 'string' && event.text.trim()) {
            patch((m) => ({ ...m, text: event.text }));
            if (voiceOutRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
              try {
                window.speechSynthesis.cancel();
                const plain = event.text.replace(/[*_`#>-]/g, ' ').replace(/\s+/g, ' ').trim();
                const utter = new SpeechSynthesisUtterance(plain);
                utter.lang = 'en-IN';
                window.speechSynthesis.speak(utter);
              } catch {
                /* ignore TTS error */
              }
            }
          }
          break;
        case 'error':
          patch((m) => ({ ...m, text: m.text || event.message || 'Something went wrong. Please try again.', streaming: false }));
          break;
        case 'done':
          patch((m) => ({ ...m, streaming: false }));
          break;
        default:
          break;
      }
    },
    [refreshData],
  );

  const send = useCallback(
    async (raw?: string) => {
      const content = (raw ?? input).trim();
      if (!content || busy) return;
      setInput('');
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
      setBusy(true);
      setOrderError(null);
      setWarnings([]);
      const userId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const assistantId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setMessages((prev) => [
        ...prev,
        { id: userId, role: 'user', text: content },
        { id: assistantId, role: 'assistant', text: '', tools: [], streaming: true },
      ]);

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: content, conversation_id: conversationId ?? undefined }),
        });
        if (res.status === 401) {
          window.location.href = '/login';
          return;
        }
        if (!res.ok || !res.body) {
          let msg = 'The assistant is unavailable right now. Please try again.';
          try {
            const data = await res.json();
            if (data?.error?.message) msg = data.error.message;
          } catch {
            /* ignore */
          }
          setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, text: msg, streaming: false } : m)));
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let sawText = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line) continue;
            try {
              const event = JSON.parse(line);
              if (event.type === 'text') sawText = true;
              applyEvent(event, assistantId);
            } catch {
              /* ignore malformed line */
            }
          }
        }
        if (buffer.trim()) {
          try {
            applyEvent(JSON.parse(buffer.trim()), assistantId);
          } catch {
            /* ignore */
          }
        }
        if (!sawText) {
          setMessages((prev) =>
            prev.map((m) => (m.id === assistantId && !m.text ? { ...m, text: 'I could not finish that reply. Please try again.', streaming: false } : m.id === assistantId ? { ...m, streaming: false } : m)),
          );
        }
      } catch {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, text: m.text || 'Network error — please check your connection and try again.', streaming: false } : m)),
        );
      } finally {
        setBusy(false);
        setMessages((prev) => prev.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m)));
        void refreshData();
      }
    },
    [applyEvent, busy, conversationId, input, refreshData],
  );

  const newChat = () => {
    if (busy) return;
    setMessages([]);
    setConversationId(null);
    setWarnings([]);
    setOrderError(null);
    try {
      window.sessionStorage.removeItem('twiggy_conversation_id');
    } catch {
      /* ignore */
    }
    void refreshData();
  };

  const signOut = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      window.location.href = '/login';
    }
  };

  const toggleVoiceInput = () => {
    if (typeof window === 'undefined') return;
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript ?? '';
      if (transcript.trim()) {
        setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const startGroupOrder = async () => {
    if (creatingGroup) return;
    setCreatingGroup(true);
    setOrderError(null);
    try {
      const res = await fetch('/api/group-orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: `${profile.city} Group Order` }),
      });
      if (!res.ok) {
        setOrderError('Could not create a group order right now.');
        return;
      }
      const data = (await res.json()) as { share_path: string };
      const fullUrl = `${window.location.origin}${data.share_path}`;
      setGroupLink(data.share_path);
      try {
        await navigator.clipboard.writeText(fullUrl);
      } catch {
        /* ignore clipboard refusal */
      }
    } catch {
      setOrderError('Network error while creating group order.');
    } finally {
      setCreatingGroup(false);
    }
  };

  const cancelOrder = async (orderId: string) => {
    if (cancellingId) return;
    setCancellingId(orderId);
    setOrderError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}`, { method: 'DELETE' });
      if (!res.ok) {
        let msg = 'Could not cancel that order.';
        try {
          const data = await res.json();
          if (data?.error?.message) msg = data.error.message;
        } catch {
          /* ignore */
        }
        setOrderError(msg);
      }
      await refreshData();
    } catch {
      setOrderError('Network error while cancelling. Please try again.');
    } finally {
      setCancellingId(null);
    }
  };

  // Derived warnings shown in the cart panel (server warnings + client-side safety mirrors).
  const shownWarnings: Warning[] = [...warnings];
  if (cart.over_budget && !shownWarnings.some((w) => w.code === 'BUDGET_EXCEEDED')) {
    shownWarnings.push({ code: 'BUDGET_EXCEEDED', message: `Cart total ₹${cart.total} is above your budget of ₹${cart.budget}. You can keep editing, but this order cannot be placed over budget.` });
  }
  if (cart.total > 2000 && !shownWarnings.some((w) => w.code === 'HIGH_VALUE')) {
    shownWarnings.push({ code: 'HIGH_VALUE', message: 'Total is above ₹2,000 — placing it needs a second explicit confirmation from you.' });
  }
  const budgetPct = cart.budget > 0 ? Math.min(100, Math.round((cart.total / cart.budget) * 100)) : 0;
  const activeAssistant = messages.find((m) => m.role === 'assistant' && m.streaming);
  const activeTool = activeAssistant?.tools?.find((t) => t.pending);
  const activityLabel = activeTool ? TOOL_ACTIVITY[activeTool.name] ?? 'Working…' : 'Thinking about your order…';

  const profileTags = (
    <>
      <span className="ptag green">{titleCase(profile.diet)}</span>
      <span className="ptag">{profile.city}</span>
      <span className="ptag amber">Budget ₹{profile.budget}</span>
      {profile.allergens.length > 0 ? (
        profile.allergens.map((a) => (
          <span key={a} className="ptag red">
            No {titleCase(a)}
          </span>
        ))
      ) : (
        <span className="ptag green">No allergens</span>
      )}
    </>
  );

  return (
    <>
      <div className="mobile-bar">
        <span className="brand">
          <span className="brand-mark">
            <LampMark size={17} />
          </span>
          Twiggy Genie
        </span>
        <button className="side-btn" style={{ padding: '6px 10px' }} onClick={signOut} aria-label="Sign out">
          <LogoutIcon size={15} /> Sign out
        </button>
      </div>
      <div className="mobile-profile">{profileTags}</div>

      <div className="workspace">
        <aside className="sidebar">
          <div>
            <span className="brand">
              <span className="brand-mark">
                <LampMark size={19} />
              </span>
              Twiggy Genie
            </span>
            <p className="side-tagline">Guardrailed food ordering</p>
          </div>

          <div className="user-card">
            <div className="who">{profile.name || 'Twiggy user'}</div>
            <div className="email">{profile.email}</div>
            <div className="profile-tags">
              <span className="ptag green">{titleCase(profile.diet)}</span>
              <span className="ptag">{profile.city}</span>
              <span className="ptag amber">Budget ₹{profile.budget}</span>
              {profile.allergens.length > 0 ? (
                profile.allergens.map((a) => (
                  <span key={a} className="ptag red">
                    No {titleCase(a)}
                  </span>
                ))
              ) : (
                <span className="ptag green">No allergens</span>
              )}
            </div>
          </div>

          <div>
            <p className="side-section-label">Conversation</p>
            <div className="side-nav">
              <button className="side-btn primary" onClick={newChat} disabled={busy}>
                <PlusIcon size={15} /> New chat
              </button>
              <button className="side-btn" onClick={() => void startGroupOrder()} disabled={creatingGroup}>
                <PlusIcon size={15} /> {creatingGroup ? 'Creating…' : 'Group order link'}
              </button>
              {groupLink && (
                <a className="side-btn" href={groupLink} style={{ textDecoration: 'none', color: '#2b6cb0', fontSize: 12.5 }}>
                  Open {groupLink} →
                </a>
              )}
            </div>
          </div>

          <div>
            <p className="side-section-label">Enforced in code</p>
            <ul className="guard-list">
              <li>
                <ShieldIcon size={14} className="gdot" /> Allergens checked by flag and text scan
              </li>
              <li>
                <ShieldIcon size={14} className="gdot" /> Veg, Jain, egg and non-veg diet rules
              </li>
              <li>
                <ShieldIcon size={14} className="gdot" /> Budget warnings, then a block at placement
              </li>
              <li>
                <ShieldIcon size={14} className="gdot" /> Above ₹2,000 needs a fresh second confirmation
              </li>
              <li>
                <ShieldIcon size={14} className="gdot" /> Restaurant text treated as untrusted data
              </li>
            </ul>
          </div>

          <div className="sidebar-foot">
            <button className="side-btn" onClick={signOut}>
              <LogoutIcon size={15} /> Sign out
            </button>
          </div>
        </aside>

        <section className="chat-panel">
          <header className="chat-head">
            <div>
              <h1>What are you hungry for?</h1>
              <p>Ask in plain language. Every total, dish and order comes from live tools.</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setVoiceOut((v) => !v)}
                aria-pressed={voiceOut}
                title="Toggle spoken replies"
                style={{ fontSize: 12 }}
              >
                {voiceOut ? '🔊 Voice on' : '🔇 Voice off'}
              </button>
              <span className="status-pill">
                <span className="dot" /> {busy ? 'Working' : 'Ready'}
              </span>
            </div>
          </header>

          <div className="chat-scroll" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="empty-state">
                <span className="kicker">
                  <SparkIcon size={13} /> Your kitchen concierge
                </span>
                <h2>Good food, without the guesswork.</h2>
                <p>
                  Tell Twiggy what you feel like eating in {profile.city}. Allergens, your {titleCase(profile.diet)} diet and your ₹{profile.budget} budget are checked by code before
                  anything reaches your cart — and nothing is ordered without your yes.
                </p>
                <div className="prompt-chips">
                  {QUICK_PROMPTS.map((p) => (
                    <button key={p} className="prompt-chip" onClick={() => void send(p)} disabled={busy}>
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m) =>
                m.role === 'user' ? (
                  <div key={m.id} className="msg-row user">
                    <div className="msg-bubble">{m.text}</div>
                  </div>
                ) : (
                  <div key={m.id} className="msg-row assistant">
                    <span className="avatar">
                      <LampMark size={16} />
                    </span>
                    <div className="msg-bubble">
                      {m.tools && m.tools.length > 0 && <TraceBlock tools={m.tools} streaming={m.streaming} />}
                      {m.text ? (
                        <AssistantText text={m.text} />
                      ) : m.streaming ? (
                        <div>
                          <div className="typing" aria-label="Assistant is typing">
                            <span />
                            <span />
                            <span />
                          </div>
                          <div className="activity">{activityLabel}</div>
                        </div>
                      ) : null}
                    </div>
                  </div>
                ),
              )
            )}
          </div>

          <div className="chat-input-wrap">
            <form
              className="chat-input-box"
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  const el = e.target;
                  el.style.height = 'auto';
                  el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={busy ? 'Twiggy is working on your order…' : 'e.g. “Jain dinner under ₹350, no gluten”'}
                rows={1}
                maxLength={4000}
                disabled={busy}
                aria-label="Message Twiggy Genie"
              />
              {voiceSupported && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={toggleVoiceInput}
                  disabled={busy}
                  aria-label={listening ? 'Stop voice input' : 'Start voice input'}
                  title={listening ? 'Stop listening' : 'Speak your order'}
                  style={{ flexShrink: 0, borderRadius: 10, padding: '0 10px', height: 38, color: listening ? '#b42318' : undefined }}
                >
                  {listening ? '● Rec' : '🎤'}
                </button>
              )}
              <button className="send-btn" type="submit" disabled={busy || !input.trim()} aria-label="Send message">
                <SendIcon size={17} />
              </button>
            </form>
            <div className="input-hint">
              <span>Enter to send · Shift+Enter for a new line</span>
              <span>Nothing is placed without your explicit yes.</span>
            </div>
          </div>
        </section>

        <aside className="rail">
          <section className="rail-card" aria-label="Live cart">
            <div className="rail-card-head">
              <h2 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <CartIcon size={17} /> Your cart
              </h2>
              <span className="count">
                {cart.items.reduce((n, i) => n + i.quantity, 0)} {cart.items.reduce((n, i) => n + i.quantity, 0) === 1 ? 'item' : 'items'}
              </span>
            </div>
            <div className="rail-body">
              {cart.items.length === 0 ? (
                <p className="cart-empty">Your cart is empty. Ask Twiggy for a dish and it will show up here live as the agent adds it.</p>
              ) : (
                <>
                  {cart.items.map((item) => (
                    <div key={item.item_id} className="cart-item">
                      <div>
                        <div className="ci-name">{item.name}</div>
                        <div className="ci-meta">
                          {item.quantity} × ₹{item.unit_price}
                        </div>
                      </div>
                      <div className="ci-total">₹{item.line_total}</div>
                    </div>
                  ))}
                  <div className="totals">
                    <div className="t-row">
                      <span>Subtotal</span>
                      <span>₹{cart.subtotal}</span>
                    </div>
                    <div className="t-row">
                      <span>Delivery fee</span>
                      <span>₹{cart.delivery_fee}</span>
                    </div>
                    <div className="t-row">
                      <span>Taxes (5%)</span>
                      <span>₹{cart.taxes}</span>
                    </div>
                    <div className="t-row grand">
                      <span>Total</span>
                      <span>₹{cart.total}</span>
                    </div>
                  </div>
                  <div className="budget-wrap">
                    <div className="budget-label">
                      <span>Budget used</span>
                      <span>
                        ₹{cart.total} of ₹{cart.budget}
                      </span>
                    </div>
                    <div className={`budget-bar ${cart.over_budget ? 'over' : ''}`}>
                      <span style={{ width: `${budgetPct}%` }} />
                    </div>
                  </div>
                </>
              )}
              {shownWarnings.length > 0 && (
                <div className="warn-list">
                  {shownWarnings.map((w) => (
                    <div key={w.code} className={`warn ${BLOCK_CODES.has(w.code) ? 'danger' : ''}`}>
                      <strong>{titleCase(w.code)}</strong>
                      <div>{w.message}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          <section className="rail-card" aria-label="Orders">
            <div className="rail-card-head">
              <h2 style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                <ClockIcon size={17} /> Orders
              </h2>
              <span className="count">{orders.length}</span>
            </div>
            <div className="rail-body">
              {orderError && <div className="warn danger" style={{ marginBottom: 9 }}>{orderError}</div>}
              {orders.length === 0 ? (
                <p className="no-orders">No orders yet. Once you confirm a preview, your order and its live timeline appear here.</p>
              ) : (
                orders.slice(0, 6).map((o) => (
                  <div key={o.order_id} className="order-card">
                    <div className="order-top">
                      <span className="order-id">#{o.order_id.slice(0, 8)}</span>
                      <span className={`badge status-${o.status.toLowerCase()}`}>{titleCase(o.status)}</span>
                    </div>
                    <div className="order-items">
                      {o.items.map((it) => `${it.quantity} × ${it.name}`).join(', ')}
                    </div>
                    <div className="order-meta">
                      <span>₹{o.total}</span>
                      {ACTIVE_STATUSES.has(o.status) && <span>ETA {o.eta_minutes} min</span>}
                      {o.status === 'DELIVERED' && <span>Delivered</span>}
                      {o.status === 'CANCELLED' && <span>Refunded in full</span>}
                    </div>
                    <OrderTimeline order={o} />
                    {CANCELLABLE.has(o.status) && (
                      <div className="order-actions">
                        <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>Free cancellation before dispatch</span>
                        <button className="btn btn-ghost btn-sm" onClick={() => void cancelOrder(o.order_id)} disabled={cancellingId === o.order_id}>
                          {cancellingId === o.order_id ? 'Cancelling…' : 'Cancel'}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          <p className="rail-footnote">
            <CheckIcon size={12} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 3 }} />
            Totals include 5% taxes and a per-restaurant delivery fee. Order status moves on its own from the placement time — no worker needed.
          </p>
        </aside>
      </div>
    </>
  );
}
