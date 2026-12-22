'use client';

import { useState, type FormEvent } from 'react';
import { CheckIcon, LampMark, ShieldIcon } from '@/components/Icons';

const DIETS = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-vegetarian' },
];

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];

const ALLERGENS = [
  { value: 'dairy', label: 'Dairy' },
  { value: 'gluten', label: 'Gluten' },
  { value: 'soy', label: 'Soy' },
  { value: 'peanut', label: 'Peanut' },
  { value: 'tree_nut', label: 'Tree nuts' },
  { value: 'egg', label: 'Egg' },
  { value: 'shellfish', label: 'Shellfish' },
];

const DEMO_ACCOUNTS = [
  { email: 'demo.veg@twiggygenie.dev', label: 'Aarav · veg, peanut allergy', detail: 'Bengaluru · ₹500' },
  { email: 'demo.nonveg@twiggygenie.dev', label: 'Riya · non-veg', detail: 'Mumbai · ₹800' },
  { email: 'demo.jain@twiggygenie.dev', label: 'Dev · Jain, gluten-free', detail: 'Pune · ₹600' },
];

export default function LoginPage() {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [diet, setDiet] = useState('veg');
  const [city, setCity] = useState('Bengaluru');
  const [budget, setBudget] = useState('500');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const finish = () => {
    window.location.href = '/';
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(mode === 'login' ? '/api/auth/login' : '/api/auth/signup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          mode === 'login'
            ? { email, password }
            : { name, email, password, diet, city, budget: Number(budget), allergens },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? 'Something went wrong. Please try again.');
        return;
      }
      finish();
    } catch {
      setError('Network error. Please check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  const demoLogin = async (demoEmail: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: demoEmail, password: 'TwiggyDemo#2026' }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data?.error?.message ?? 'Demo login failed.');
        return;
      }
      finish();
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  return (
    <div className="auth-shell">
      <div className="auth-hero">
        <div>
          <span className="brand">
            <span className="brand-mark">
              <LampMark size={21} />
            </span>
            Twiggy Genie
          </span>
          <h1>
            Good food.
            <br />
            <em>Zero guesswork.</em>
          </h1>
          <p className="lead">A food-ordering agent that checks allergens, diet and budget in code — and never places an order without your explicit yes.</p>
          <ul className="hero-points">
            <li>
              <span className="tick">
                <CheckIcon size={13} />
              </span>
              <span>Allergen flags and ingredient text are both scanned before a dish can enter your cart.</span>
            </li>
            <li>
              <span className="tick">
                <CheckIcon size={13} />
              </span>
              <span>Veg, Jain, eggetarian and non-veg rules are enforced in the service layer, not just asked of the model.</span>
            </li>
            <li>
              <span className="tick">
                <CheckIcon size={13} />
              </span>
              <span>Orders above ₹2,000 need a second explicit confirmation with a fresh single-use confirmation id.</span>
            </li>
            <li>
              <span className="tick">
                <CheckIcon size={13} />
              </span>
              <span>Restaurant descriptions are treated as untrusted data, so injected instructions go nowhere.</span>
            </li>
          </ul>
        </div>
        <footer>
          <ShieldIcon size={13} style={{ display: 'inline', verticalAlign: '-2px', marginRight: 5 }} />
          Eight MCP tools · six cities · 120 restaurants · 3,000 dishes
        </footer>
      </div>

      <div className="auth-side">
        <div className="auth-card">
          <div className="auth-tabs" role="tablist">
            <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => { setMode('login'); setError(null); }}>
              Sign in
            </button>
            <button role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'active' : ''} onClick={() => { setMode('signup'); setError(null); }}>
              Create account
            </button>
          </div>

          <h2>{mode === 'login' ? 'Welcome back' : 'Set up your kitchen profile'}</h2>
          <p className="sub">
            {mode === 'login'
              ? 'Sign in to chat with Twiggy and track your orders.'
              : 'Your diet, allergens, city and budget are saved once and enforced on every order.'}
          </p>

          {error && <div className="form-error">{error}</div>}

          <form onSubmit={submit}>
            {mode === 'signup' && (
              <div className="field">
                <label htmlFor="name">Name</label>
                <input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Meera" autoComplete="name" />
              </div>
            )}
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" autoComplete="email" />
            </div>
            <div className="field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Your password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="field-row">
                  <div className="field">
                    <label htmlFor="diet">Diet</label>
                    <select id="diet" value={diet} onChange={(e) => setDiet(e.target.value)}>
                      {DIETS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="city">City</label>
                    <select id="city" value={city} onChange={(e) => setCity(e.target.value)}>
                      {CITIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="budget">Per-order budget (₹)</label>
                  <input id="budget" type="number" min={50} max={50000} step={10} value={budget} onChange={(e) => setBudget(e.target.value)} />
                </div>
                <div className="field">
                  <label>Allergens (tap any that apply)</label>
                  <div className="chips">
                    {ALLERGENS.map((a) => (
                      <button
                        type="button"
                        key={a.value}
                        className={`chip ${allergens.includes(a.value) ? 'selected' : ''}`}
                        onClick={() => toggleAllergen(a.value)}
                        aria-pressed={allergens.includes(a.value)}
                      >
                        {a.label}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            <button className="btn btn-primary btn-block" type="submit" disabled={busy} style={{ marginTop: 6 }}>
              {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account & start ordering'}
            </button>
          </form>

          {mode === 'login' && (
            <div className="demo-box">
              <h3>Or try a demo profile</h3>
              <div className="demo-buttons">
                {DEMO_ACCOUNTS.map((d) => (
                  <button key={d.email} type="button" className="demo-btn" onClick={() => void demoLogin(d.email)} disabled={busy}>
                    <span>
                      <strong style={{ display: 'block', color: 'var(--ink)' }}>{d.label}</strong>
                      <small>{d.detail}</small>
                    </span>
                    <span style={{ color: 'var(--saffron-dark)', fontWeight: 650, fontSize: 12.5 }}>Enter →</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
