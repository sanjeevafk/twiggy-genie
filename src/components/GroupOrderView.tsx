'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { LampMark } from './Icons';

interface GroupItem {
  id: string;
  friend_name: string;
  dish_id: string;
  name: string;
  restaurant_name: string;
  veg_type: string;
  allergens: string[];
  unit_price: number;
  quantity: number;
  line_total: number;
}

interface GroupData {
  code: string;
  city: string;
  title: string;
  status: string;
  host_user_id: string;
  items: GroupItem[];
  subtotal: number;
  delivery_fee: number;
  taxes: number;
  total: number;
  share_path: string;
}

interface DishOption {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  restaurant_name: string;
  cuisine: string;
  delivery_fee: number;
}

export function GroupOrderView({
  initialGroup,
  initialDishes,
  isHost,
}: {
  initialGroup: GroupData;
  initialDishes: DishOption[];
  isHost: boolean;
}) {
  const [group, setGroup] = useState<GroupData>(initialGroup);
  const [dishes, setDishes] = useState<DishOption[]>(initialDishes);
  const [friendName, setFriendName] = useState('');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const shareUrl = typeof window !== 'undefined' ? `${window.location.origin}${group.share_path}` : group.share_path;

  const refresh = useCallback(
    async (search = query) => {
      try {
        const res = await fetch(`/api/group-orders/${group.code}?q=${encodeURIComponent(search)}`, { cache: 'no-store' });
        if (!res.ok) return;
        const data = (await res.json()) as { group: GroupData; dishes: DishOption[] };
        setGroup(data.group);
        setDishes(data.dishes);
      } catch {
        /* ignore transient poll error */
      }
    },
    [group.code, query],
  );

  useEffect(() => {
    const t = setInterval(() => void refresh(query), 10_000);
    return () => clearInterval(t);
  }, [query, refresh]);

  const addItem = async (dishId: string, quantity: number, nameOverride?: string) => {
    const who = (nameOverride ?? friendName).trim();
    if (!who) {
      setErr('Enter your name first so the group knows who added what.');
      return;
    }
    setErr(null);
    setMsg(null);
    setBusyId(dishId);
    try {
      const res = await fetch(`/api/group-orders/${group.code}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ friend_name: who, item_id: dishId, quantity }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data?.error?.message ?? 'Could not update group order.');
      } else {
        setGroup(data as GroupData);
        setMsg(quantity > 0 ? `Updated ${who}'s item.` : `Removed ${who}'s item.`);
      }
    } catch {
      setErr('Network error. Please try again.');
    } finally {
      setBusyId(null);
    }
  };

  const importToCart = async () => {
    setImporting(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(`/api/group-orders/${group.code}/import`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setErr(data?.error?.message ?? 'Could not import group order.');
      } else {
        const blockedCount = Array.isArray(data.blocked) ? data.blocked.length : 0;
        setMsg(
          blockedCount > 0
            ? `Added ${data.added.length} dish(es) to your cart. ${blockedCount} blocked by your host guardrails (${data.blocked.map((b: any) => b.name).join(', ')}).`
            : `All ${data.added.length} dish(es) loaded into your cart! Head back to Genie to preview and confirm.`,
        );
      }
    } catch {
      setErr('Network error while importing.');
    } finally {
      setImporting(false);
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setMsg(`Share this link: ${shareUrl}`);
    }
  };

  return (
    <div style={{ minHeight: '100vh', background: '#faf6ef', color: '#2b241c', padding: '24px 16px', fontFamily: 'system-ui, sans-serif' }}>
      <div style={{ maxWidth: 980, margin: '0 auto' }}>
        <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 20 }}>
          <Link href="/" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, textDecoration: 'none', color: 'inherit', fontWeight: 700, fontSize: 18 }}>
            <span className="brand-mark">
              <LampMark size={18} />
            </span>
            Twiggy Genie · Group Order
          </Link>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => void copyLink()}>
              {copied ? 'Link copied!' : 'Copy share link'}
            </button>
            <Link href="/" className="btn btn-ghost btn-sm" style={{ textDecoration: 'none' }}>
              Back to chat
            </Link>
          </div>
        </header>

        <div style={{ background: '#fff', border: '1px solid #e6dccb', borderRadius: 16, padding: 18, marginBottom: 18 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
            <h1 style={{ margin: 0, fontSize: 22 }}>{group.title}</h1>
            <span className="ptag green">{group.city} · Code {group.code}</span>
          </div>
          <p style={{ margin: '6px 0 0', fontSize: 14, color: '#6b5d4c' }}>
            Share this link with friends. Everyone adds their dish below; the host loads it into their cart where code guardrails still run before ordering.
          </p>
          {err && <div className="warn danger" style={{ marginTop: 10 }}>{err}</div>}
          {msg && <div className="warn" style={{ marginTop: 10, background: '#eff7ef', borderColor: '#b7dfb8', color: '#1f5a23' }}>{msg}</div>}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(280px, 1fr)', gap: 18, alignItems: 'start' }}>
          <section style={{ background: '#fff', border: '1px solid #e6dccb', borderRadius: 16, padding: 18 }}>
            <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Add your dish</h2>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 10, marginBottom: 14 }}>
              <input
                value={friendName}
                onChange={(e) => setFriendName(e.target.value)}
                placeholder="Your name (e.g. Priya)"
                maxLength={40}
                style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #d9cbb6', fontSize: 14 }}
              />
              <input
                value={query}
                onChange={(e) => {
                  const v = e.target.value;
                  setQuery(v);
                  void refresh(v);
                }}
                placeholder={`Search dishes in ${group.city}…`}
                style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid #d9cbb6', fontSize: 14 }}
              />
            </div>

            <div style={{ display: 'grid', gap: 8, maxHeight: 460, overflowY: 'auto' }}>
              {dishes.map((d) => (
                <div
                  key={d.dish_id}
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, border: '1px solid #efe7da', borderRadius: 12, padding: '10px 12px' }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: 14 }}>
                      {d.name}{' '}
                      <span className={`ptag ${d.veg_type === 'veg' ? 'green' : 'amber'}`} style={{ marginLeft: 4 }}>
                        {d.jain_friendly ? 'Jain' : d.veg_type}
                      </span>
                    </div>
                    <div style={{ fontSize: 12.5, color: '#6b5d4c' }}>
                      {d.restaurant_name} · {d.cuisine} · Delivery ₹{d.delivery_fee}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <strong>₹{d.price}</strong>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busyId === d.dish_id}
                      onClick={() => void addItem(d.dish_id, 1)}
                    >
                      {busyId === d.dish_id ? '…' : '+ Add'}
                    </button>
                  </div>
                </div>
              ))}
              {dishes.length === 0 && <p style={{ fontSize: 13.5, color: '#6b5d4c' }}>No matching open dishes found.</p>}
            </div>
          </section>

          <aside style={{ background: '#fff', border: '1px solid #e6dccb', borderRadius: 16, padding: 18 }}>
            <h2 style={{ margin: '0 0 12px', fontSize: 17 }}>Shared cart ({group.items.reduce((n, i) => n + i.quantity, 0)} items)</h2>
            {group.items.length === 0 ? (
              <p style={{ fontSize: 13.5, color: '#6b5d4c' }}>No items yet. Enter your name on the left and add something!</p>
            ) : (
              <>
                <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
                  {group.items.map((it) => (
                    <div key={it.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, borderBottom: '1px solid #f0e8dc', paddingBottom: 8 }}>
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13.5 }}>{it.name}</div>
                        <div style={{ fontSize: 12, color: '#6b5d4c' }}>
                          {it.friend_name} · {it.restaurant_name} · {it.quantity} × ₹{it.unit_price}
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 600, fontSize: 13.5 }}>₹{it.line_total}</span>
                        <button
                          className="btn btn-ghost btn-sm"
                          style={{ padding: '2px 7px' }}
                          onClick={() => void addItem(it.dish_id, 0, it.friend_name)}
                          aria-label={`Remove ${it.name}`}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="totals">
                  <div className="t-row">
                    <span>Subtotal</span>
                    <span>₹{group.subtotal}</span>
                  </div>
                  <div className="t-row">
                    <span>Delivery fee</span>
                    <span>₹{group.delivery_fee}</span>
                  </div>
                  <div className="t-row">
                    <span>Taxes (5%)</span>
                    <span>₹{group.taxes}</span>
                  </div>
                  <div className="t-row grand">
                    <span>Total</span>
                    <span>₹{group.total}</span>
                  </div>
                </div>
              </>
            )}

            {isHost && group.items.length > 0 && (
              <button
                className="btn btn-primary"
                style={{ width: '100%', marginTop: 14 }}
                disabled={importing}
                onClick={() => void importToCart()}
              >
                {importing ? 'Importing…' : 'Load into my cart (runs guardrails)'}
              </button>
            )}
          </aside>
        </div>
      </div>
    </div>
  );
}
