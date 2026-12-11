#!/usr/bin/env node
// src/routes/pro.test.js — LOT 16b. Tests d'intégration HTTP des routes
// médecin (GET /pro/blood-type/queue, GET /pro/blood-type/:userId/proof-url,
// POST /pro/blood-type/:userId/decision). Supabase remplacé par
// src/test-support/fake-supabase.js (mock.module), même convention que les
// autres tests d'intégration depuis le lot 14a.
//
// Exécution : node --experimental-test-module-mocks --test src/routes/pro.test.js

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSupabase } from '../test-support/fake-supabase.js';

const TOKEN_CITIZEN = 'token-citizen';      // compte normal, pas médecin
const TOKEN_DOCTOR = 'token-doctor-real';   // médecin réel, pas de test
const TOKEN_TEST_DOCTOR = 'token-doctor-test'; // médecin de test

const CITIZEN_ID = 'citizen-1';       // profil normal, pending
const PATIENT_TEST_ID = 'patient-test-1'; // profil is_test_account, pending

const { supabase: fakeSupabase, db } = createFakeSupabase({
  users: {
    [TOKEN_CITIZEN]: { id: CITIZEN_ID, email: 'citizen@test.local', user_metadata: {} },
    [TOKEN_DOCTOR]: { id: 'doctor-real-1', email: 'doctor@test.local', user_metadata: {} },
    [TOKEN_TEST_DOCTOR]: { id: 'doctor-test-1', email: 'doctor-test@test.local', user_metadata: {} },
  },
  seed: {
    // blood_type_review_log n'est pas dans la forme par défaut de
    // createFakeSupabase() (seulement profiles/emergency_contacts/
    // training_progress/notifications/health_centers) — initialisé ici
    // explicitement plutôt que de compter sur une initialisation paresseuse
    // via le premier insert() réel d'un test antérieur dans ce fichier.
    blood_type_review_log: [],
    doctors: [
      { user_id: 'doctor-real-1', full_name: 'Dr Réel', active: true, is_test_account: false },
      { user_id: 'doctor-test-1', full_name: 'Dr Test', active: true, is_test_account: true },
    ],
    profiles: [
      {
        id: CITIZEN_ID, name: 'Citoyen Normal', blood_type: 'O+', blood_type_status: 'pending',
        blood_type_proof_path: `${CITIZEN_ID}/proof.jpg`, blood_type_proof_uploaded_at: '2026-01-01T00:00:00.000Z',
        is_test_account: false,
      },
      {
        id: PATIENT_TEST_ID, name: 'Patient Test', blood_type: 'A+', blood_type_status: 'pending',
        blood_type_proof_path: `${PATIENT_TEST_ID}/proof.jpg`, blood_type_proof_uploaded_at: '2026-01-02T00:00:00.000Z',
        is_test_account: true,
      },
    ],
  },
});

mock.module('../supabase.js', {
  exports: { supabase: fakeSupabase, createAuthClient: () => fakeSupabase },
});

// Fichiers réellement présents en Storage pour les deux profils ci-dessus —
// nécessaire pour que GET .../proof-url (createSignedUrl) réussisse.
await fakeSupabase.storage.from('blood-type-proofs').upload(`${CITIZEN_ID}/proof.jpg`, Buffer.from('fake-jpeg-bytes'));
await fakeSupabase.storage.from('blood-type-proofs').upload(`${PATIENT_TEST_ID}/proof.jpg`, Buffer.from('fake-jpeg-bytes'));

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

async function getQueue(base, token) {
  return fetch(`${base}/api/pro/blood-type/queue`, { headers: authHeaders(token) });
}
async function getProofUrl(base, token, userId) {
  return fetch(`${base}/api/pro/blood-type/${userId}/proof-url`, { headers: authHeaders(token) });
}
async function postDecision(base, token, userId, body) {
  return fetch(`${base}/api/pro/blood-type/${userId}/decision`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify(body),
  });
}

test('GET /pro — sert pro.html (route propre, lot 16c)', async () => {
  await withServer(async (base) => {
    const res = await fetch(`${base}/pro`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /html/);
    const body = await res.text();
    assert.match(body, /pro-app\.jsx/, 'la page /pro doit charger pro-app.jsx');
  });
});

test('Les 3 routes /api/pro/blood-type/* portent Cache-Control: no-store (lot 16c)', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const queueRes = await getQueue(base, TOKEN_DOCTOR);
      assert.equal(queueRes.headers.get('cache-control'), 'no-store');
      const proofRes = await getProofUrl(base, TOKEN_DOCTOR, CITIZEN_ID);
      assert.equal(proofRes.headers.get('cache-control'), 'no-store');
      const decisionRes = await postDecision(base, TOKEN_DOCTOR, 'already-done-cache-test', { decision: 'approved' });
      assert.equal(decisionRes.headers.get('cache-control'), 'no-store');
    });
  });
});

test('Compte citoyen (pas médecin) -> 403 sur les 3 routes', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      assert.equal((await getQueue(base, TOKEN_CITIZEN)).status, 403);
      assert.equal((await getProofUrl(base, TOKEN_CITIZEN, CITIZEN_ID)).status, 403);
      assert.equal((await postDecision(base, TOKEN_CITIZEN, CITIZEN_ID, { decision: 'approved' })).status, 403);
    });
  });
});

test('Médecin réel, drapeau global OFF, pas is_test_account -> 404 sur les 3 routes', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      assert.equal((await getQueue(base, TOKEN_DOCTOR)).status, 404);
      assert.equal((await getProofUrl(base, TOKEN_DOCTOR, CITIZEN_ID)).status, 404);
      assert.equal((await postDecision(base, TOKEN_DOCTOR, CITIZEN_ID, { decision: 'approved' })).status, 404);
    });
  });
});

test('Médecin de test, drapeau global OFF -> ne voit QUE les dossiers de profils is_test_account (frontière dédiée)', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      const queueRes = await getQueue(base, TOKEN_TEST_DOCTOR);
      assert.equal(queueRes.status, 200);
      const queue = await queueRes.json();
      assert.deepEqual(queue.map((d) => d.id), [PATIENT_TEST_ID], 'le dossier non-test ne doit pas apparaître');

      // Consultation/décision sur le profil NON-test -> bloquées (404),
      // même pour un médecin de test.
      assert.equal((await getProofUrl(base, TOKEN_TEST_DOCTOR, CITIZEN_ID)).status, 404);
      assert.equal((await postDecision(base, TOKEN_TEST_DOCTOR, CITIZEN_ID, { decision: 'approved' })).status, 404);

      // Sur le profil de test -> fonctionne.
      const proofRes = await getProofUrl(base, TOKEN_TEST_DOCTOR, PATIENT_TEST_ID);
      assert.equal(proofRes.status, 200);
    });
  });
});

test('Drapeau global ON -> un médecin (même pas is_test_account) voit tous les dossiers pending', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const queueRes = await getQueue(base, TOKEN_DOCTOR);
      assert.equal(queueRes.status, 200);
      const queue = await queueRes.json();
      assert.deepEqual(new Set(queue.map((d) => d.id)), new Set([CITIZEN_ID, PATIENT_TEST_ID]));
    });
  });
});

test('La file d\'attente ne renvoie jamais plus que {id, name, bloodType, uploadedAt}', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const queue = await (await getQueue(base, TOKEN_DOCTOR)).json();
      for (const dossier of queue) {
        assert.deepEqual(Object.keys(dossier).sort(), ['bloodType', 'id', 'name', 'uploadedAt'].sort());
      }
    });
  });
});

test('proof-url — échec fermé : si la ligne d\'audit "viewed" échoue, aucune URL signée n\'est générée', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const realFrom = fakeSupabase.from;
      const realStorageFrom = fakeSupabase.storage.from;
      fakeSupabase.from = (table) => {
        if (table !== 'blood_type_review_log') return realFrom(table);
        return { insert: async () => ({ data: null, error: { message: 'panne simulée' } }) };
      };
      fakeSupabase.storage.from = () => {
        throw new Error('createSignedUrl ne doit JAMAIS être atteint si le journal a échoué');
      };
      try {
        const res = await getProofUrl(base, TOKEN_DOCTOR, CITIZEN_ID);
        assert.equal(res.status, 500);
      } finally {
        fakeSupabase.from = realFrom;
        fakeSupabase.storage.from = realStorageFrom;
      }
    });
  });
});

test('decision — refus sans reasonCode -> 400', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await postDecision(base, TOKEN_DOCTOR, CITIZEN_ID, { decision: 'rejected' });
      assert.equal(res.status, 400);
    });
  });
});

test('decision — reasonCode invalide -> 400', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await postDecision(base, TOKEN_DOCTOR, CITIZEN_ID, { decision: 'rejected', reasonCode: 'invalide' });
      assert.equal(res.status, 400);
    });
  });
});

test('decision — reasonNote trop longue (>140) -> 400', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await postDecision(base, TOKEN_DOCTOR, CITIZEN_ID, {
        decision: 'rejected', reasonCode: 'other', reasonNote: 'x'.repeat(141),
      });
      assert.equal(res.status, 400);
    });
  });
});

test('decision — refus valide : profil repasse à declared, motif posé, journal + notification écrits', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      // Profil dédié pour ne pas interférer avec les autres tests.
      db.profiles.push({
        id: 'reject-me', name: 'À refuser', blood_type: 'B+', blood_type_status: 'pending',
        blood_type_proof_path: 'reject-me/proof.jpg', blood_type_proof_uploaded_at: '2026-01-03T00:00:00.000Z',
        is_test_account: false,
      });
      const res = await postDecision(base, TOKEN_DOCTOR, 'reject-me', {
        decision: 'rejected', reasonCode: 'illegible', reasonNote: 'photo trop sombre',
      });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.bloodTypeStatus, 'declared');

      const profile = db.profiles.find((p) => p.id === 'reject-me');
      assert.equal(profile.blood_type_status, 'declared');
      assert.equal(profile.blood_type_last_rejection_code, 'illegible');
      assert.equal(profile.blood_type_last_rejection_note, 'photo trop sombre');
      assert.ok(profile.blood_type_last_rejection_at);

      const logRow = db.blood_type_review_log.find((r) => r.user_id === 'reject-me' && r.event_type === 'rejected');
      assert.ok(logRow, 'une ligne de journal "rejected" doit exister');
      assert.equal(logRow.reason_code, 'illegible');

      const notif = db.notifications.find((n) => n.user_id === 'reject-me');
      assert.ok(notif, 'une notification doit être créée');
      assert.equal(notif.type, 'blood_type_rejected');
    });
  });
});

test('decision — validation : profil passe à verified, verified_by posé, refus effacé, journal + notification écrits', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      db.profiles.push({
        id: 'approve-me', name: 'À valider', blood_type: 'AB-', blood_type_status: 'pending',
        blood_type_proof_path: 'approve-me/proof.jpg', blood_type_proof_uploaded_at: '2026-01-04T00:00:00.000Z',
        is_test_account: false,
        blood_type_last_rejection_code: 'other', blood_type_last_rejection_note: 'ancien refus',
      });
      const res = await postDecision(base, TOKEN_DOCTOR, 'approve-me', { decision: 'approved' });
      assert.equal(res.status, 200);
      const json = await res.json();
      assert.equal(json.bloodTypeStatus, 'verified');

      const profile = db.profiles.find((p) => p.id === 'approve-me');
      assert.equal(profile.blood_type_status, 'verified');
      assert.equal(profile.blood_type_verified_by, 'doctor-real-1');
      assert.ok(profile.blood_type_verified_at);
      assert.equal(profile.blood_type_last_rejection_code, null, 'un ancien refus doit être effacé par une validation');

      const logRow = db.blood_type_review_log.find((r) => r.user_id === 'approve-me' && r.event_type === 'approved');
      assert.ok(logRow);

      const notif = db.notifications.find((n) => n.user_id === 'approve-me');
      assert.ok(notif);
      assert.equal(notif.type, 'blood_type_verified');
    });
  });
});

test('decision — course : deux décisions concurrentes sur le même dossier, une seule gagne', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      db.profiles.push({
        id: 'race-me', name: 'Course', blood_type: 'O-', blood_type_status: 'pending',
        blood_type_proof_path: 'race-me/proof.jpg', blood_type_proof_uploaded_at: '2026-01-05T00:00:00.000Z',
        is_test_account: false,
      });
      const [resA, resB] = await Promise.all([
        postDecision(base, TOKEN_DOCTOR, 'race-me', { decision: 'approved' }),
        postDecision(base, TOKEN_DOCTOR, 'race-me', { decision: 'approved' }),
      ]);
      const statuses = [resA.status, resB.status].sort();
      assert.deepEqual(statuses, [200, 409], 'exactement une des deux doit réussir, l\'autre doit recevoir 409');

      const profile = db.profiles.find((p) => p.id === 'race-me');
      assert.equal(profile.blood_type_status, 'verified');

      const approvedLogs = db.blood_type_review_log.filter((r) => r.user_id === 'race-me' && r.event_type === 'approved');
      assert.equal(approvedLogs.length, 1, 'une seule ligne de journal "approved" doit exister, pas deux');
    });
  });
});

test('decision — dossier déjà traité -> 409, pas une seconde écriture', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      db.profiles.push({
        id: 'already-done', name: 'Déjà traité', blood_type: 'O+', blood_type_status: 'verified',
        blood_type_proof_path: null, is_test_account: false,
      });
      const res = await postDecision(base, TOKEN_DOCTOR, 'already-done', { decision: 'approved' });
      assert.equal(res.status, 409);
    });
  });
});
