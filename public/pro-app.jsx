// pro-app.jsx — Espace professionnel (lot 16c), médecins uniquement.
// Point d'entrée séparé (public/pro.html), hors de la colonne mobile et de
// la machinerie de navigation de l'app réelle (frames.jsx/app-live.jsx) —
// page desktop autonome : tableau (file d'attente) + panneau de détail.
//
// Sécurité (voir CLAUDE.md, Décisions techniques, lot 16c) :
//  - Jeton en sessionStorage, jamais localStorage — effacé à la fermeture
//    de l'onglet/navigateur, pas seulement à la déconnexion explicite.
//  - Déconnexion automatique après 15 minutes d'inactivité (useInactivityLogout).
//  - Aucun jeton ni identifiant de dossier dans l'URL de la page (tout
//    l'état de sélection reste en mémoire React, jamais un paramètre).
//  - L'image du justificatif est récupérée via fetch({cache:'no-store',
//    referrerPolicy:'no-referrer'}) puis convertie en blob local plutôt
//    qu'un <img src={urlSignée}> direct — un <img> suivrait les en-têtes
//    de cache/Referer du serveur Supabase Storage distant, qu'on ne
//    maîtrise pas depuis ce frontend.
//  - Toutes les chaînes affichées (nom, note de refus) sont rendues comme
//    de simples enfants texte JSX — jamais dangerouslySetInnerHTML, jamais
//    de construction de chaîne HTML — React les échappe par construction.

const REASON_CODES = ['illegible', 'name_mismatch', 'type_mismatch', 'not_accepted', 'other'];
const INACTIVITY_TIMEOUT_MS = 15 * 60 * 1000;

const SESSION_KEYS = {
  token: 'pro_token',
  refreshToken: 'pro_refresh_token',
  expiresAt: 'pro_expires_at',
  doctorName: 'pro_doctor_name',
};

function loadSession() {
  try {
    const token = sessionStorage.getItem(SESSION_KEYS.token);
    if (!token) return null;
    const expiresAtRaw = sessionStorage.getItem(SESSION_KEYS.expiresAt);
    return {
      token,
      refreshToken: sessionStorage.getItem(SESSION_KEYS.refreshToken) || null,
      expiresAt: expiresAtRaw ? Number(expiresAtRaw) : null,
      doctorName: sessionStorage.getItem(SESSION_KEYS.doctorName) || '',
    };
  } catch {
    return null;
  }
}

function saveSession({ token, refreshToken, expiresAt, doctorName }) {
  try {
    sessionStorage.setItem(SESSION_KEYS.token, token);
    if (refreshToken) sessionStorage.setItem(SESSION_KEYS.refreshToken, refreshToken);
    if (expiresAt) sessionStorage.setItem(SESSION_KEYS.expiresAt, String(expiresAt));
    if (doctorName != null) sessionStorage.setItem(SESSION_KEYS.doctorName, doctorName);
  } catch {}
}

function clearSession() {
  try {
    Object.values(SESSION_KEYS).forEach((k) => sessionStorage.removeItem(k));
  } catch {}
}

// Rafraîchit le JWT si proche de l'expiration, avant tout appel — même
// principe que public/api-client.js (app mobile), réécrit en autonome ici
// puisque /pro ne charge pas ce fichier (base/URL différentes, pas de
// window.SM à faire vivre).
let refreshPromise = null;
async function refreshIfNeeded() {
  const session = loadSession();
  if (!session || !session.refreshToken || !session.expiresAt) return;
  if (Date.now() < session.expiresAt - 2 * 60 * 1000) return;
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
      });
      if (!res.ok) throw new Error('refresh failed');
      const data = await res.json();
      saveSession({ ...session, token: data.token, refreshToken: data.refreshToken, expiresAt: data.expiresAt });
    } catch {
      clearSession();
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function proFetch(path, opts = {}) {
  await refreshIfNeeded();
  const session = loadSession();
  const headers = { ...(opts.headers || {}) };
  if (session?.token) headers.authorization = 'Bearer ' + session.token;
  return fetch(path, { ...opts, headers });
}

function useInactivityLogout(onTimeout, enabled) {
  React.useEffect(() => {
    if (!enabled) return;
    let timer = null;
    function reset() {
      clearTimeout(timer);
      timer = setTimeout(onTimeout, INACTIVITY_TIMEOUT_MS);
    }
    const events = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, reset));
    reset();
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [enabled, onTimeout]);
}

// ── Petits composants partagés (pas de frames.jsx ici — page autonome) ────
function Msg({ tone, children }) {
  const colors = {
    danger: { bg: '#FDEDEC', fg: '#C0392B' },
    success: { bg: '#E8F6ED', fg: '#1B7A3D' },
    info: { bg: '#F1F2F4', fg: 'var(--sm-ink)' },
  }[tone] || { bg: '#F1F2F4', fg: 'var(--sm-ink)' };
  return (
    <div style={{ background: colors.bg, color: colors.fg, borderRadius: 8, padding: '10px 14px', fontSize: 13, fontWeight: 600, fontFamily: 'var(--font-ui)' }}>
      {children}
    </div>
  );
}

const inputStyle = {
  width: '100%', border: '1.5px solid var(--sm-line)', borderRadius: 8, padding: '9px 12px',
  fontSize: 14, fontFamily: 'var(--font-ui)', boxSizing: 'border-box', marginTop: 4, marginBottom: 14,
};
const buttonPrimary = {
  padding: '9px 16px', borderRadius: 8, background: 'var(--sm-blue)', color: 'white', border: 'none',
  fontSize: 14, fontWeight: 600, fontFamily: 'var(--font-ui)', cursor: 'pointer',
};
const buttonDanger = {
  padding: '9px 16px', borderRadius: 8, background: '#C0392B', color: 'white', border: 'none',
  fontSize: 14, fontWeight: 600, fontFamily: 'var(--font-ui)', cursor: 'pointer',
};
const buttonGhost = {
  padding: '9px 16px', borderRadius: 8, background: '#F1F2F4', color: 'var(--sm-ink)', border: 'none',
  fontSize: 14, fontWeight: 600, fontFamily: 'var(--font-ui)', cursor: 'pointer',
};

// ── Connexion ────────────────────────────────────────────────────────────
function LoginView({ onLoggedIn, initialMessage }) {
  const t = useTranslation();
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState(initialMessage || '');

  async function handleSubmit(e) {
    e.preventDefault();
    if (!email.trim() || !password) { setError(t('auth.error_fill_fields')); return; }
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || t('auth.error_invalid_credentials'));
        setLoading(false);
        return;
      }

      // POST /api/auth/login ne sait rien du rôle médecin — seule une
      // route /api/pro/* peut confirmer l'accès (requireDoctor + le
      // drapeau de désactivation, voir src/routes/pro.js).
      const queueRes = await fetch('/api/pro/blood-type/queue', {
        headers: { authorization: 'Bearer ' + data.token },
      });
      if (queueRes.status === 403 || queueRes.status === 404) {
        setError(t('pro.login_access_denied'));
        setLoading(false);
        return;
      }
      if (!queueRes.ok) {
        setError(t('common.network_error'));
        setLoading(false);
        return;
      }
      const queueData = await queueRes.json();

      const doctorName = data.user?.name || '';
      saveSession({ token: data.token, refreshToken: data.refreshToken, expiresAt: data.expiresAt, doctorName });
      onLoggedIn({ doctorName, initialQueue: queueData });
    } catch {
      setError(t('auth.error_network'));
      setLoading(false);
    }
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--font-ui)' }}>
      <form onSubmit={handleSubmit} style={{ background: 'white', borderRadius: 16, boxShadow: 'var(--sm-shadow)', padding: 32, width: 360 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: '0 0 4px', color: 'var(--sm-ink)' }}>{t('pro.title')}</h1>
        <p style={{ fontSize: 14, color: 'var(--sm-ink-500)', margin: '0 0 20px' }}>{t('pro.login_subtitle')}</p>
        {error && <div style={{ marginBottom: 16 }}><Msg tone="danger">{error}</Msg></div>}
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--sm-ink-700)' }}>{t('pro.login_email_label')}</label>
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={inputStyle} autoComplete="username" />
        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--sm-ink-700)' }}>{t('pro.login_password_label')}</label>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} style={inputStyle} autoComplete="current-password" />
        <button type="submit" disabled={loading} style={{ ...buttonPrimary, width: '100%' }}>
          {loading ? t('pro.login_loading') : t('pro.login_submit')}
        </button>
      </form>
    </div>
  );
}

// ── File d'attente ──────────────────────────────────────────────────────
function QueueTable({ queue, error, onRetry, selectedId, onSelect }) {
  const t = useTranslation();
  const thStyle = { textAlign: 'left', fontSize: 12, fontWeight: 700, color: 'var(--sm-ink-500)', padding: '8px 12px', borderBottom: '1.5px solid var(--sm-line)' };
  const tdStyle = { fontSize: 14, padding: '10px 12px', borderBottom: '1px solid var(--sm-line)' };

  return (
    <div style={{ flex: 1, padding: 24, overflowY: 'auto' }}>
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: '0 0 16px', color: 'var(--sm-ink)' }}>{t('pro.queue_title')}</h2>
      {error && (
        <div style={{ marginBottom: 16 }}>
          <Msg tone="danger">{error}</Msg>
          <button onClick={onRetry} style={{ ...buttonGhost, marginTop: 10 }}>{t('common.retry')}</button>
        </div>
      )}
      {!error && queue === null && <p style={{ color: 'var(--sm-ink-500)', fontFamily: 'var(--font-ui)' }}>{t('pro.queue_loading')}</p>}
      {!error && queue !== null && queue.length === 0 && (
        <p style={{ color: 'var(--sm-ink-400)', fontFamily: 'var(--font-ui)' }}>{t('pro.queue_empty')}</p>
      )}
      {!error && queue && queue.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-ui)' }}>
          <thead>
            <tr>
              <th style={thStyle}>{t('pro.queue_col_name')}</th>
              <th style={thStyle}>{t('pro.queue_col_blood_type')}</th>
              <th style={thStyle}>{t('pro.queue_col_date')}</th>
            </tr>
          </thead>
          <tbody>
            {queue.map((d) => (
              <tr
                key={d.id} onClick={() => onSelect(d.id)}
                style={{ cursor: 'pointer', background: d.id === selectedId ? 'var(--sm-red-soft)' : 'transparent' }}
              >
                <td style={tdStyle}>{d.name}</td>
                <td style={tdStyle}>{d.bloodType}</td>
                <td style={tdStyle}>{d.uploadedAt ? new Date(d.uploadedAt).toLocaleDateString() : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

// ── Panneau de détail ───────────────────────────────────────────────────
function DetailPanel({ userId, dossier, onDecided }) {
  const t = useTranslation();
  const [imageUrl, setImageUrl] = React.useState(null);
  const [imageLoading, setImageLoading] = React.useState(false);
  const [imageError, setImageError] = React.useState('');
  const [rejecting, setRejecting] = React.useState(false);
  const [reasonCode, setReasonCode] = React.useState('');
  const [reasonNote, setReasonNote] = React.useState('');
  const [decisionLoading, setDecisionLoading] = React.useState(false);
  const [decisionError, setDecisionError] = React.useState('');
  const blobUrlRef = React.useRef(null);

  function revokeCurrentBlob() {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }

  const loadImage = React.useCallback(async (id) => {
    if (!id) return;
    setImageLoading(true);
    setImageError('');
    revokeCurrentBlob();
    setImageUrl(null);
    try {
      const urlRes = await proFetch(`/api/pro/blood-type/${id}/proof-url`);
      if (!urlRes.ok) throw new Error('proof-url failed');
      const { url } = await urlRes.json();
      // Jamais mis en cache localement, jamais de Referer envoyé à Supabase
      // Storage : fetch() + blob local plutôt qu'un <img src> direct (voir
      // en-tête du fichier).
      const imgRes = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer' });
      if (!imgRes.ok) throw new Error('image fetch failed');
      const blob = await imgRes.blob();
      const blobUrl = URL.createObjectURL(blob);
      blobUrlRef.current = blobUrl;
      setImageUrl(blobUrl);
    } catch {
      setImageError(t('pro.detail_proof_error'));
    }
    setImageLoading(false);
  }, [t]);

  React.useEffect(() => {
    setRejecting(false);
    setReasonCode('');
    setReasonNote('');
    setDecisionError('');
    loadImage(userId);
    return () => revokeCurrentBlob();
    // eslint-disable-next-line
  }, [userId]);

  async function submitDecision(decision) {
    setDecisionLoading(true);
    setDecisionError('');
    try {
      const body = decision === 'rejected'
        ? { decision, reasonCode, reasonNote: reasonNote || undefined }
        : { decision };
      const res = await proFetch(`/api/pro/blood-type/${userId}/decision`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409) {
        setDecisionError(t('pro.detail_decision_conflict'));
        setDecisionLoading(false);
        return;
      }
      if (!res.ok) {
        setDecisionError(data.error || t('pro.detail_decision_error'));
        setDecisionLoading(false);
        return;
      }
      onDecided(userId, decision);
    } catch {
      setDecisionError(t('pro.detail_decision_error'));
      setDecisionLoading(false);
    }
  }

  if (!userId) {
    return (
      <div style={{ width: 380, borderLeft: '1px solid var(--sm-line)', padding: 24, color: 'var(--sm-ink-400)', fontFamily: 'var(--font-ui)' }}>
        {t('pro.detail_empty')}
      </div>
    );
  }

  return (
    <div style={{ width: 380, borderLeft: '1px solid var(--sm-line)', padding: 24, overflowY: 'auto', fontFamily: 'var(--font-ui)' }}>
      <h3 style={{ fontSize: 16, fontWeight: 700, margin: '0 0 4px', color: 'var(--sm-ink)' }}>{dossier?.name}</h3>
      <p style={{ fontSize: 13, color: 'var(--sm-ink-500)', margin: '0 0 18px' }}>
        {t('pro.detail_blood_type_label')} : <strong style={{ color: 'var(--sm-ink)' }}>{dossier?.bloodType}</strong>
      </p>

      <p style={{ fontSize: 13, fontWeight: 700, margin: '0 0 8px', color: 'var(--sm-ink)' }}>{t('pro.detail_proof_label')}</p>
      {imageLoading && <p style={{ color: 'var(--sm-ink-500)', fontSize: 13 }}>{t('pro.detail_proof_loading')}</p>}
      {imageError && (
        <div style={{ marginBottom: 12 }}>
          <Msg tone="danger">{imageError}</Msg>
          <button onClick={() => loadImage(userId)} style={{ ...buttonGhost, marginTop: 10 }}>{t('pro.detail_proof_refresh')}</button>
        </div>
      )}
      {!imageLoading && !imageError && imageUrl && (
        <div style={{ marginBottom: 12 }}>
          <img src={imageUrl} alt="" referrerPolicy="no-referrer" style={{ maxWidth: '100%', borderRadius: 8, display: 'block', marginBottom: 8, border: '1px solid var(--sm-line)' }} />
          <button onClick={() => loadImage(userId)} style={buttonGhost}>{t('pro.detail_proof_refresh')}</button>
        </div>
      )}

      {decisionError && <div style={{ marginBottom: 12 }}><Msg tone="danger">{decisionError}</Msg></div>}

      {!rejecting ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
          <button onClick={() => submitDecision('approved')} disabled={decisionLoading} style={buttonPrimary}>
            {t('pro.detail_approve')}
          </button>
          <button onClick={() => setRejecting(true)} disabled={decisionLoading} style={buttonDanger}>
            {t('pro.detail_reject')}
          </button>
        </div>
      ) : (
        <div style={{ marginTop: 16 }}>
          <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--sm-ink-700)' }}>{t('pro.detail_reject_reason_label')}</label>
          <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} style={inputStyle}>
            <option value="">{t('pro.detail_reject_reason_placeholder')}</option>
            {REASON_CODES.map((code) => (
              <option key={code} value={code}>{t('profile.blood_type_rejection_' + code)}</option>
            ))}
          </select>
          <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--sm-ink-700)' }}>{t('pro.detail_reject_note_label')}</label>
          <textarea
            value={reasonNote} maxLength={140} rows={3}
            onChange={(e) => setReasonNote(e.target.value)}
            style={{ ...inputStyle, resize: 'vertical' }}
          />
          <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
            <button
              onClick={() => submitDecision('rejected')} disabled={decisionLoading || !reasonCode}
              style={{ ...buttonDanger, opacity: !reasonCode ? 0.5 : 1 }}
            >
              {t('pro.detail_reject_confirm')}
            </button>
            <button onClick={() => setRejecting(false)} disabled={decisionLoading} style={buttonGhost}>
              {t('pro.detail_reject_cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Application ─────────────────────────────────────────────────────────
function ProApp() {
  const t = useTranslation();
  const [loggedIn, setLoggedIn] = React.useState(false);
  const [doctorName, setDoctorName] = React.useState('');
  const [queue, setQueue] = React.useState(null);
  const [queueError, setQueueError] = React.useState('');
  const [selectedId, setSelectedId] = React.useState(null);
  const [loginMessage, setLoginMessage] = React.useState('');
  const [toast, setToast] = React.useState('');

  // Restauration de session (sessionStorage) au chargement — revérifie
  // l'accès via la file d'attente elle-même, jamais en supposant que le
  // jeton restauré donne encore accès (révocation, drapeau coupé depuis...).
  React.useEffect(() => {
    const session = loadSession();
    if (!session) return;
    (async () => {
      const res = await proFetch('/api/pro/blood-type/queue');
      if (!res.ok) {
        clearSession();
        return;
      }
      const data = await res.json();
      setQueue(data);
      setDoctorName(session.doctorName || '');
      setLoggedIn(true);
    })();
  }, []);

  const handleInactivityLogout = React.useCallback(() => {
    clearSession();
    setLoggedIn(false);
    setQueue(null);
    setSelectedId(null);
    setLoginMessage(t('pro.session_expired_inactivity'));
  }, [t]);
  useInactivityLogout(handleInactivityLogout, loggedIn);

  function handleLogout() {
    clearSession();
    setLoggedIn(false);
    setQueue(null);
    setSelectedId(null);
    setLoginMessage('');
  }

  async function loadQueue() {
    setQueueError('');
    const res = await proFetch('/api/pro/blood-type/queue');
    if (!res.ok) {
      setQueueError(t('pro.queue_error'));
      return;
    }
    const data = await res.json();
    setQueue(data);
  }

  function handleDecided(decidedId, decision) {
    setQueue((q) => (q || []).filter((d) => d.id !== decidedId));
    setSelectedId((id) => (id === decidedId ? null : id));
    setToast(decision === 'approved' ? t('pro.detail_decision_approved') : t('pro.detail_decision_rejected'));
    setTimeout(() => setToast(''), 4000);
  }

  if (!loggedIn) {
    return (
      <LoginView
        initialMessage={loginMessage}
        onLoggedIn={({ doctorName: name, initialQueue }) => {
          setDoctorName(name);
          setQueue(initialQueue);
          setLoggedIn(true);
          setLoginMessage('');
        }}
      />
    );
  }

  const selectedDossier = (queue || []).find((d) => d.id === selectedId) || null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh', fontFamily: 'var(--font-ui)' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 24px', background: 'white', borderBottom: '1px solid var(--sm-line)' }}>
        <div style={{ fontWeight: 700, fontSize: 17, color: 'var(--sm-ink)' }}>{t('pro.title')}</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <span style={{ fontSize: 13, color: 'var(--sm-ink-500)' }}>{t('pro.logged_in_as_prefix')} {doctorName}</span>
          <button onClick={handleLogout} style={buttonGhost}>{t('pro.logout')}</button>
        </div>
      </header>
      {toast && (
        <div style={{ padding: '10px 24px' }}>
          <Msg tone="success">{toast}</Msg>
        </div>
      )}
      <div style={{ flex: 1, display: 'flex' }}>
        <QueueTable queue={queue} error={queueError} onRetry={loadQueue} selectedId={selectedId} onSelect={setSelectedId} />
        <DetailPanel userId={selectedId} dossier={selectedDossier} onDecided={handleDecided} />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(<ProApp />);
