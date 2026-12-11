#!/usr/bin/env node
// src/routes/api.blood-type-proof.test.js — LOT 16-0. Tests d'intégration
// HTTP du drapeau de désactivation sur les routes citoyen existantes
// (POST/DELETE/GET /api/medical-record/blood-type-proof, lot 8) et sur
// GET /api/config (bloodTypeVerificationEnabled). Supabase remplacé par
// src/test-support/fake-supabase.js (mock.module), comme les tests LOT 14a.
//
// Exécution : node --experimental-test-module-mocks --test src/routes/api.blood-type-proof.test.js

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeSupabase } from '../test-support/fake-supabase.js';

const TOKEN_NORMAL = 'token-normal-user';
const TOKEN_TEST = 'token-test-user';
const FAKE_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wA=';

const { supabase: fakeSupabase, db } = createFakeSupabase({
  users: {
    [TOKEN_NORMAL]: { id: 'user-normal', email: 'normal@test.local', user_metadata: {} },
    [TOKEN_TEST]: { id: 'user-test', email: 'test@test.local', user_metadata: {} },
  },
  seed: {
    profiles: [
      { id: 'user-normal', name: 'Normal', is_test_account: false, blood_type_proof_path: null },
      { id: 'user-test', name: 'Test', is_test_account: true, blood_type_proof_path: null },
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

// async + await explicite sur fn() : un simple `return fn()` dans un
// try/finally exécute le finally dès que la promesse est RENVOYÉE (pas
// résolue), donc avant que le corps asynchrone n'ait seulement commencé —
// ça remettait l'ancienne valeur de l'env avant même que la requête HTTP ne
// soit faite, rendant withGlobalFlag('true', ...) sans effet observable.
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

async function postProof(base, token) {
  return fetch(`${base}/api/medical-record/blood-type-proof`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ file: FAKE_JPEG_DATA_URL }),
  });
}

async function getProof(base, token) {
  return fetch(`${base}/api/medical-record/blood-type-proof`, {
    headers: { authorization: `Bearer ${token}` },
  });
}

async function deleteProof(base, token) {
  return fetch(`${base}/api/medical-record/blood-type-proof`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
}

test('GET /api/config — expose le drapeau global (OFF par défaut)', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/config`);
      const json = await res.json();
      assert.equal(json.bloodTypeVerificationEnabled, false);
    });
  });
});

test('GET /api/config — expose le drapeau global ON', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/config`);
      const json = await res.json();
      assert.equal(json.bloodTypeVerificationEnabled, true);
    });
  });
});

test('Drapeau global OFF, profil normal -> 404 sur POST/GET/DELETE', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      assert.equal((await postProof(base, TOKEN_NORMAL)).status, 404);
      assert.equal((await getProof(base, TOKEN_NORMAL)).status, 404);
      assert.equal((await deleteProof(base, TOKEN_NORMAL)).status, 404);
    });
  });
});

test('Drapeau global OFF, profil is_test_account=true -> POST/GET/DELETE fonctionnent', async () => {
  await withGlobalFlag(undefined, async () => {
    await withServer(async (base) => {
      const postRes = await postProof(base, TOKEN_TEST);
      assert.equal(postRes.status, 200);
      const postJson = await postRes.json();
      assert.equal(postJson.hasBloodTypeProof, true);

      const getRes = await getProof(base, TOKEN_TEST);
      assert.equal(getRes.status, 200);

      const delRes = await deleteProof(base, TOKEN_TEST);
      assert.equal(delRes.status, 200);
    });
  });
});

test('Drapeau global ON -> fonctionne aussi pour un profil normal', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const postRes = await postProof(base, TOKEN_NORMAL);
      assert.equal(postRes.status, 200);
      // Nettoyage pour ne pas influencer un test ultérieur du même fichier.
      await deleteProof(base, TOKEN_NORMAL);
    });
  });
});

test('POST — un nouvel envoi efface le motif de refus précédent (lot 16d)', async () => {
  await withGlobalFlag('true', async () => {
    await withServer(async (base) => {
      const profile = db.profiles.find((p) => p.id === 'user-normal');
      profile.blood_type_last_rejection_code = 'type_mismatch';
      profile.blood_type_last_rejection_note = 'ancien refus';
      const res = await postProof(base, TOKEN_NORMAL);
      assert.equal(res.status, 200);
      assert.equal(profile.blood_type_last_rejection_code, null);
      assert.equal(profile.blood_type_last_rejection_note, null);
      // Nettoyage.
      await deleteProof(base, TOKEN_NORMAL);
    });
  });
});
