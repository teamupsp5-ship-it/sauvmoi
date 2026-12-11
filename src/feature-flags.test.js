#!/usr/bin/env node
// src/feature-flags.test.js — LOT 16-0. Tests purs (aucun mock, aucune
// requête réseau) du drapeau de désactivation de la validation du groupe
// sanguin par un médecin.
//
// Exécution : node --test src/feature-flags.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBloodTypeVerificationGloballyEnabled, isBloodTypeVerificationEnabledForUser } from './feature-flags.js';

function withEnv(value, fn) {
  const prev = process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
  try {
    if (value === undefined) delete process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
    else process.env.BLOOD_TYPE_VERIFICATION_ENABLED = value;
    return fn();
  } finally {
    if (prev === undefined) delete process.env.BLOOD_TYPE_VERIFICATION_ENABLED;
    else process.env.BLOOD_TYPE_VERIFICATION_ENABLED = prev;
  }
}

test('isBloodTypeVerificationGloballyEnabled() — absente -> false', () => {
  withEnv(undefined, () => assert.equal(isBloodTypeVerificationGloballyEnabled(), false));
});

test('isBloodTypeVerificationGloballyEnabled() — "true" -> true', () => {
  withEnv('true', () => assert.equal(isBloodTypeVerificationGloballyEnabled(), true));
});

test('isBloodTypeVerificationGloballyEnabled() — toute autre valeur -> false (ex. "1", "TRUE")', () => {
  withEnv('1', () => assert.equal(isBloodTypeVerificationGloballyEnabled(), false));
  withEnv('TRUE', () => assert.equal(isBloodTypeVerificationGloballyEnabled(), false));
});

test('isBloodTypeVerificationEnabledForUser() — drapeau global ON -> true même sans is_test_account', () => {
  withEnv('true', () => {
    assert.equal(isBloodTypeVerificationEnabledForUser({ is_test_account: false }), true);
    assert.equal(isBloodTypeVerificationEnabledForUser(null), true);
  });
});

test('isBloodTypeVerificationEnabledForUser() — drapeau global OFF, profil is_test_account=true -> true', () => {
  withEnv(undefined, () => {
    assert.equal(isBloodTypeVerificationEnabledForUser({ is_test_account: true }), true);
  });
});

test('isBloodTypeVerificationEnabledForUser() — drapeau global OFF, profil normal -> false', () => {
  withEnv(undefined, () => {
    assert.equal(isBloodTypeVerificationEnabledForUser({ is_test_account: false }), false);
    assert.equal(isBloodTypeVerificationEnabledForUser(null), false);
    assert.equal(isBloodTypeVerificationEnabledForUser(undefined), false);
  });
});
