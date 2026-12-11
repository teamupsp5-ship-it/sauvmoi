// src/feature-flags.js — LOT 16. Drapeau de désactivation en production de
// la fonctionnalité "validation du groupe sanguin par un médecin" (lot 16),
// tant que l'autorisation ARTCI n'est pas obtenue. Couvre à la fois les
// routes citoyen existantes (envoi/retrait/lecture du justificatif, lot 8,
// gated depuis le lot 16-0) et les futures routes médecin (lot 16b) — un
// seul interrupteur, une seule fonction pure, pas de logique dupliquée
// entre les deux familles de routes.

export function isBloodTypeVerificationGloballyEnabled() {
  return process.env.BLOOD_TYPE_VERIFICATION_ENABLED === 'true';
}

// `profile` : ligne Supabase `profiles` (ou tout objet exposant
// is_test_account). Un profil marqué is_test_account (colonne ajoutée au
// lot 16a-SQL) garde l'accès même si le drapeau global est OFF — permet de
// tester sans attendre l'autorisation ARTCI, jamais activé pour un vrai
// compte utilisateur.
export function isBloodTypeVerificationEnabledForUser(profile) {
  return isBloodTypeVerificationGloballyEnabled() || !!profile?.is_test_account;
}
