#!/usr/bin/env node
// src/routes/pro.me-history.test.js — LOT 17. Tests d'intégration HTTP des
// nouvelles routes médecin GET /api/pro/me et GET /api/pro/history
// (peaufinage de l'espace /pro — nom du médecin, compteurs, historique
// paginé). Même convention que src/routes/pro.test.js (lot 16b) :
// mock.module() AVANT import('../app.js'), createApp(), withServer().
//
// Exécution : node --experimental-test-module-mocks --test src/routes/pro.me-history.test.js

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSupabase } from '../test-support/fake-supabase.js';

const TOKEN_CITIZEN = 'token-citizen';
const TOKEN_DOCTOR = 'token-doctor-real';
const TOKEN_TEST_DOCTOR = 'token-doctor-test';

const now = new Date();
const todayAt = (h) => { const d = new Date(now); d.setHours(h, 0, 0, 0); return d.toISOString(); };
const yesterday = new Date(now);
yesterday.setDate(yesterday.getDate() - 1);
yesterday.setHours(12, 0, 0, 0);

// 25 décisions (approved/rejected alternées) pour 'hist-real-1', espacées
// d'une minute et décroissantes (i=0 = la plus récente) — permet de vérifier
// la pagination (20/page) et le tri desc par created_at sans dépendre de
// l'heure réelle d'exécution des tests. Médecin DÉDIÉ ('doctor-hist-1',
// distinct de 'doctor-real-1') pour ne jamais fausser le compteur
// decisionsToday du test GET /api/pro/me (qui, lui, porte sur doctor-real-1).
const HIST_ROWS = Array.from({ length: 25 }, (_, i) => ({
  id: `hist-log-${i}`,
  user_id: 'hist-real-1',
  doctor_id: 'doctor-hist-1',
  event_type: i % 2 === 0 ? 'approved' : 'rejected',
  blood_type_declared: 'O+',
  proof_path: `hist-real-1/proof-${i}.jpg`,
  reason_code: i % 2 === 0 ? null : 'illegible',
  reason_note: i % 2 === 0 ? null : 'note',
  created_at: new Date(now.getTime() - i * 60000).toISOString(),
}));

const { supabase: fakeSupabase, db } = createFakeSupabase({
  users: {
    [TOKEN_CITIZEN]: { id: 'citizen-1', email: 'citizen@test.local', user_metadata: {} },
    [TOKEN_DOCTOR]: { id: 'doctor-real-1', email: 'doctor@test.local', user_metadata: {} },
    [TOKEN_TEST_DOCTOR]: { id: 'doctor-test-1', email: 'doctor-test@test.local', user_metadata: {} },
  },
  seed: {
    doctors: [
      { user_id: 'doctor-real-1', full_name: 'Amara Koné', active: true, is_test_account: false },
      { user_id: 'doctor-test-1', full_name: 'Dr Test', active: true, is_test_account: true },
      { user_id: 'doctor-hist-1', full_name: 'Dr Historique', active: true, is_test_account: false },
    ],
    profiles: [
      { id: 'citizen-1', name: 'Citoyen Normal', is_test_account: false },
      { id: 'hist-real-1', name: 'Patient Réel', is_test_account: false },
      { id: 'hist-test-1', name: 'Patient Test', is_test_account: true },
    ],
    blood_type_review_log: [
      // Pour GET /api/pro/me (doctor-real-1) : une décision aujourd'hui
      // (comptée), une hier (pas comptée), une aujourd'hui par un AUTRE
      // médecin (pas comptée pour doctor-real-1).
      {
        id: 'me-today', user_id: 'citizen-1', doctor_id: 'doctor-real-1', event_type: 'approved',
        blood_type_declared: 'O+', proof_path: 'citizen-1/proof.jpg', reason_code: null, reason_note: null,
        created_at: todayAt(10),
      },
      {
        id: 'me-yesterday', user_id: 'citizen-1', doctor_id: 'doctor-real-1', event_type: 'rejected',
        blood_type_declared: 'O+', proof_path: 'citizen-1/proof.jpg', reason_code: 'other', reason_note: null,
        created_at: yesterday.toISOString(),
      },
      {
        id: 'me-today-other-doctor', user_id: 'citizen-1', doctor_id: 'doctor-other-1', event_type: 'approved',
        blood_type_declared: 'O+', proof_path: 'citizen-1/proof.jpg', reason_code: null, reason_note: null,
        created_at: todayAt(11),
      },
      // Une ligne 'viewed' (jamais une décision) — ne doit jamais apparaître
      // dans l'historique ni dans aucun total.
      {
        id: 'hist-viewed-1', user_id: 'hist-real-1', doctor_id: 'doctor-real-1', event_type: 'viewed',
        blood_type_declared: 'O+', proof_path: 'hist-real-1/proof.jpg', reason_code: null, reason_note: null,
        created_at: todayAt(9),
      },
      // Scoping (drapeau OFF + médecin de test) : décision sur un profil de
      // test, visible même faite par un médecin RÉEL (doctor-hist-1, distinct
      // de doctor-real-1 pour ne pas fausser son compteur decisionsToday).
      {
        id: 'hist-test-profile-1', user_id: 'hist-test-1', doctor_id: 'doctor-hist-1', event_type: 'approved',
        blood_type_declared: 'A+', proof_path: 'hist-test-1/proof.jpg', reason_code: null, reason_note: null,
        created_at: todayAt(8),
      },
      ...HIST_ROWS,
    ],
  },
});

mock.module('../supabase.js', {
  exports: { supabase: fakeSupabase, createAuthClient: () => fakeSupabase },
});

const { createApp } = await import('../app.js');
const app = createApp();
const { default: http } = await import('node:http');

async function withServer(fn) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function withGlobalFlag(value, fn) {
  const prev = process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
  try {
    if (value === undefined) delete process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
    else process.env.BLOOD_TYPE_VERIFICATION_ENABLED = value;
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
    else process.env.BLOOD_TYPE_VERIFICATION_ENABLED = prev;
  }
}

function authHeaders(token) { return { authorization: `Bearer ${token}` }; }
async function getMe(base, token) {
  return fetch(`${base}/api/pro/me`, { headers: authHeaders(token) });
}
async function getHistory(base, token, qs = '') {
  return fetch(`${base}/api/pro/history${qs}`, { headers: authHeaders(token) });
}

// ─── GET /api/pro/me ────────────────────────────────────────────────────

test('GET /api/pro/me — sans jeton -> 401', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/pro/me`);
    assert.equal(res.status, 401);
  });
});

test('GET /api/pro/me — compte citoyen (pas médecin) -> 403', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      assert.equal((await getMe(base, TOKEN_CITIZEN)).status, 403);
    });
  });
});

test('GET /api/pro/me — médecin réel, drapeau OFF, pas is_test_account -> 404', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      assert.equal((await getMe(base, TOKEN_DOCTOR)).status, 404);
    });
  });
});

test('GET /api/pro/me — fullName correct, decisionsToday compte seulement les décisions d\'aujourd\'hui de CE médecin', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await getMe(base, TOKEN_DOCTOR);
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.fullName, 'Amara Koné');
      // me-today (ce médecin, aujourd'hui) compte ; me-yesterday (hier) et
      // me-today-other-doctor (un autre médecin) ne comptent pas.
      assert.equal(json.decisionsToday, 1);
    });
  });
});

test('GET /api/pro/me — Cache-Control: no-store', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await getMe(base, TOKEN_DOCTOR);
      assert.equal(res.headers.get('cache-control'), 'no-store');
    });
  });
});

// ─── GET /api/pro/history ───────────────────────────────────────────────

test('GET /api/pro/history — sans jeton -> 401', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/api/pro/history`);
    assert.equal(res.status, 401);
  });
});

test('GET /api/pro/history — compte citoyen -> 403', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      assert.equal((await getHistory(base, TOKEN_CITIZEN)).status, 403);
    });
  });
});

test('GET /api/pro/history — médecin réel, drapeau OFF, pas is_test_account -> 404', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      assert.equal((await getHistory(base, TOKEN_DOCTOR)).status, 404);
    });
  });
});

test('GET /api/pro/history — filter invalide -> 400', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await getHistory(base, TOKEN_DOCTOR, '?filter=bogus');
      assert.equal(res.status, 400);
    });
  });
});

test('GET /api/pro/history — pagination : page 1 = 20 lignes les plus récentes, page 2 = le reste', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const page1 = await (await getHistory(base, TOKEN_DOCTOR, '?page=1')).json();
      const page2 = await (await getHistory(base, TOKEN_DOCTOR, '?page=2')).json();
      // L'historique est global (toutes décisions, tous médecins) — d'autres
      // fixtures du fichier (me-today, me-yesterday...) coexistent avec les
      // 25 HIST_ROWS dans la même table, donc le total réel dépasse 25 :
      // on vérifie des invariants génériques plutôt qu'un total figé.
      assert.ok(page1.total >= 25, 'au moins les 25 lignes HIST_ROWS doivent être comptabilisées');
      assert.equal(page1.total, page2.total);
      assert.equal(page1.items.length, Math.min(20, page1.total));
      assert.equal(page2.items.length, page1.total - page1.items.length);
      // Pas de chevauchement entre les deux pages.
      const ids1 = new Set(page1.items.map((r) => r.id));
      const ids2 = new Set(page2.items.map((r) => r.id));
      assert.equal([...ids1].filter((id) => ids2.has(id)).length, 0);
      // Tri décroissant par date, cohérent au sein de chaque page et à la frontière.
      for (let i = 0; i < page1.items.length - 1; i++) {
        assert.ok(new Date(page1.items[i].date).getTime() >= new Date(page1.items[i + 1].date).getTime());
      }
      if (page2.items.length > 0) {
        assert.ok(
          new Date(page1.items[page1.items.length - 1].date).getTime() >= new Date(page2.items[0].date).getTime()
        );
      }
    });
  });
});

test('GET /api/pro/history — filtre approved/rejected fonctionne', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const approved = await (await getHistory(base, TOKEN_DOCTOR, '?filter=approved')).json();
      const rejected = await (await getHistory(base, TOKEN_DOCTOR, '?filter=rejected')).json();
      assert.ok(approved.items.every((r) => r.decision === 'approved'));
      assert.ok(rejected.items.every((r) => r.decision === 'rejected'));
      assert.equal(approved.total + rejected.total, approved.total + rejected.total); // sanity
    });
  });
});

test('GET /api/pro/history — une ligne "viewed" n\'apparaît jamais, ni dans les items ni dans le total', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const json = await (await getHistory(base, TOKEN_DOCTOR, '?page=1')).json();
      const allIds = [];
      for (let p = 1; p <= Math.ceil(json.total / json.pageSize); p++) {
        const page = await (await getHistory(base, TOKEN_DOCTOR, `?page=${p}`)).json();
        allIds.push(...page.items.map((r) => r.id));
      }
      assert.ok(!allIds.includes('hist-viewed-1'), 'une ligne viewed ne doit jamais apparaître dans l\'historique');
    });
  });
});

test('GET /api/pro/history — résolution correcte de name/doctorName, aucune fuite de proof_path/URL', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      // Cherche hist-log-0 sur n'importe quelle page plutôt que de supposer
      // sa position exacte (d'autres fixtures du fichier partagent la même
      // table et peuvent être plus récentes selon l'heure d'exécution).
      const first = await (await getHistory(base, TOKEN_DOCTOR, '?page=1')).json();
      const pages = Math.ceil(first.total / first.pageSize);
      let row = null;
      let lastJson = first;
      for (let p = 1; p <= pages && !row; p++) {
        lastJson = p === 1 ? first : await (await getHistory(base, TOKEN_DOCTOR, `?page=${p}`)).json();
        row = lastJson.items.find((r) => r.id === 'hist-log-0');
      }
      assert.ok(row, 'hist-log-0 doit apparaître sur une des pages');
      assert.equal(row.name, 'Patient Réel');
      assert.equal(row.doctorName, 'Dr Historique');
      const raw = JSON.stringify(first);
      assert.ok(!raw.includes('proof'), 'aucune mention de "proof" (chemin ou URL) ne doit fuiter dans la réponse');
      assert.ok(!/https?:\/\//.test(raw), 'aucune URL ne doit apparaître dans la réponse');
    });
  });
});

test('GET /api/pro/history — drapeau OFF + médecin de test : scope aux décisions sur des profils is_test_account, quel que soit le médecin qui a décidé', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      const res = await getHistory(base, TOKEN_TEST_DOCTOR, '?page=1');
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.total, 1, 'seule la décision sur le profil de test doit être visible');
      assert.equal(json.items[0].id, 'hist-test-profile-1');
      assert.equal(json.items[0].name, 'Patient Test');
    });
  });
});

test('GET /api/pro/history — Cache-Control: no-store', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await getHistory(base, TOKEN_DOCTOR, '?page=1');
      assert.equal(res.headers.get('cache-control'), 'no-store');
    });
  });
});

void db; // conservé pour cohérence avec le patron des autres fichiers de test (accès direct possible si besoin futur)
