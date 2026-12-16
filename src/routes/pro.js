import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { supabase } from '../supabase.js';
import { requireAuth } from './auth.js';
import { isOptionalString } from '../validate.js';
import { isBloodTypeVerificationGloballyEnabled } from '../feature-flags.js';

const router = Router();

// Durée de vie courte de l'URL signée du justificatif (lot 16b) — juste
// assez pour qu'un <img>/une visionneuse charge l'image côté médecin ;
// une nouvelle consultation redemande une nouvelle URL (et journalise un
// nouvel événement 'viewed', voir plus bas).
const PROOF_URL_TTL_SECONDS = 60;

const REASON_CODES = ['illegible', 'name_mismatch', 'type_mismatch', 'not_accepted', 'other'];

// ─── requireDoctor ──────────────────────────────────────────────────────────
// Après requireAuth : relit la table doctors depuis la base à CHAQUE
// requête (jamais une information fournie par le client, contrainte 4 de
// la conception lot 16a) et attache req.doctor. 403 — distinct du 404 que
// renvoie ensuite requireFeatureEnabledForDoctor — un compte qui n'est
// simplement pas médecin reçoit une réponse claire ; seul l'état du
// drapeau de désactivation reste délibérément ambigu (voir plus bas).
async function requireDoctor(req, res, next) {
  const { data: doctor, error } = await supabase
    .from('doctors')
    .select('user_id, full_name, active, is_test_account')
    .eq('user_id', req.user.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: 'Vérification du compte médecin échouée' });
  if (!doctor || !doctor.active) return res.status(403).json({ error: 'Accès réservé aux comptes médecins' });
  req.doctor = doctor;
  next();
}

// ─── Drapeau de désactivation, scope médecin ───────────────────────────────
// Un médecin de test (doctors.is_test_account) garde l'accès même si le
// drapeau global est OFF, mais UNIQUEMENT aux dossiers de profils
// eux-mêmes marqués profiles.is_test_account — jamais aux vrais comptes
// utilisateurs, même par un médecin de test. Portée appliquée à CHAQUE
// requête (file d'attente, consultation, décision), jamais seulement à
// l'entrée de la route.
function isFeatureEnabledForDoctor(doctor) {
  return isBloodTypeVerificationGloballyEnabled() || !!doctor?.is_test_account;
}

// `true` : aucune restriction supplémentaire (drapeau global ON, tous les
// dossiers pending sont visibles/décidables). `false` : le médecin ne voit/
// consulte/décide QUE les dossiers de profils eux-mêmes is_test_account.
function mustScopeToTestProfiles() {
  return !isBloodTypeVerificationGloballyEnabled();
}

// 404 générique (jamais 403) — même principe que le reste de l'app (voir
// CLAUDE.md, lot 16-0) : ne jamais laisser une réponse distinguer
// "fonctionnalité désactivée pour ce médecin" d'une route qui n'existerait
// pas, ni "ce dossier n'est pas un dossier de test" d'un dossier qui
// n'existe pas.
function sendUnavailable(res) {
  return res.status(404).json({ error: 'Introuvable' });
}

// ─── Rate limiting — par médecin (req.user.id posé par requireAuth) ───────
// Même convention que chatLimiter (routes/chat.js) : keyGenerator enveloppe
// le repli req.ip (filet de sécurité théoriquement inatteignable, requireAuth
// s'exécute toujours avant) avec ipKeyGenerator() pour éviter l'avertissement
// ERR_ERL_KEY_GEN_IPV6 et un contournement par rotation d'adresse IPv6.
function doctorKeyGenerator(req) {
  return req.user?.id || ipKeyGenerator(req.ip);
}

const queueLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false,
  keyGenerator: doctorKeyGenerator,
  message: { error: 'Trop de requêtes. Réessayez dans quelques minutes.' },
});
const proofUrlLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: doctorKeyGenerator,
  message: { error: 'Trop de requêtes. Réessayez dans quelques minutes.' },
});
const decisionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: doctorKeyGenerator,
  message: { error: 'Trop de requêtes. Réessayez dans quelques minutes.' },
});

// ─── File d'attente ─────────────────────────────────────────────────────────
// Minimisation (contrainte 5 de la conception) : uniquement id/name/
// blood_type/uploaded_at — jamais allergies, contacts, ni aucune autre
// donnée du dossier, structurellement imposé par le select() explicite
// ci-dessous (pas de select('*')) et par le .map() qui ne recopie que ces
// 4 champs vers la réponse JSON.
router.get('/pro/blood-type/queue', requireAuth, requireDoctor, queueLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store'); // données de santé — jamais en cache (lot 16c)
  res.set('Pragma', 'no-cache');
  if (!isFeatureEnabledForDoctor(req.doctor)) return sendUnavailable(res);
  try {
    let query = supabase
      .from('profiles')
      .select('id, name, blood_type, blood_type_proof_uploaded_at')
      .eq('blood_type_status', 'pending');
    if (mustScopeToTestProfiles()) query = query.eq('is_test_account', true);
    const { data, error } = await query.order('blood_type_proof_uploaded_at', { ascending: true });
    if (error) throw error;
    res.json((data || []).map((p) => ({
      id: p.id, name: p.name || '', bloodType: p.blood_type || '', uploadedAt: p.blood_type_proof_uploaded_at,
    })));
  } catch (e) {
    console.error('[pro] file d\'attente groupe sanguin échouée:', e.message);
    res.status(500).json({ error: 'File d\'attente indisponible' });
  }
});

// ─── URL signée du justificatif ─────────────────────────────────────────────
// Échec fermé (contrainte explicite du lot 16b) : si la ligne d'audit
// 'viewed' ne s'écrit pas, on NE GÉNÈRE PAS l'URL signée — jamais un accès
// au justificatif qui ne serait pas journalisé.
router.get('/pro/blood-type/:userId/proof-url', requireAuth, requireDoctor, proofUrlLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  if (!isFeatureEnabledForDoctor(req.doctor)) return sendUnavailable(res);
  const { userId } = req.params;
  try {
    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('blood_type, blood_type_status, blood_type_proof_path, is_test_account')
      .eq('id', userId)
      .maybeSingle();
    if (profileErr) throw profileErr;
    if (!profile || profile.blood_type_status !== 'pending' || !profile.blood_type_proof_path) {
      return sendUnavailable(res);
    }
    if (mustScopeToTestProfiles() && !profile.is_test_account) return sendUnavailable(res);

    const { error: logErr } = await supabase.from('blood_type_review_log').insert({
      user_id: userId,
      doctor_id: req.user.id,
      event_type: 'viewed',
      blood_type_declared: profile.blood_type || '',
      proof_path: profile.blood_type_proof_path,
    });
    if (logErr) {
      console.error('[pro] journal d\'audit (viewed) échoué, URL signée refusée pour', userId, ':', logErr.message);
      return res.status(500).json({ error: 'Consultation indisponible' });
    }

    const { data: signed, error: signErr } = await supabase.storage
      .from('blood-type-proofs')
      .createSignedUrl(profile.blood_type_proof_path, PROOF_URL_TTL_SECONDS);
    if (signErr) throw signErr;

    res.json({ url: signed.signedUrl, expiresInSeconds: PROOF_URL_TTL_SECONDS });
  } catch (e) {
    console.error('[pro] URL signée du justificatif échouée pour', userId, ':', e.message);
    res.status(500).json({ error: 'Consultation indisponible' });
  }
});

// ─── Décision ────────────────────────────────────────────────────────────────
router.post('/pro/blood-type/:userId/decision', requireAuth, requireDoctor, decisionLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  if (!isFeatureEnabledForDoctor(req.doctor)) return sendUnavailable(res);
  const { userId } = req.params;
  const { decision, reasonCode, reasonNote } = req.body || {};

  if (decision !== 'approved' && decision !== 'rejected') {
    return res.status(400).json({ error: 'Décision invalide' });
  }
  if (decision === 'rejected' && !REASON_CODES.includes(reasonCode)) {
    return res.status(400).json({ error: 'Motif de refus requis' });
  }
  if (!isOptionalString(reasonNote, 140)) {
    return res.status(400).json({ error: 'Note trop longue (140 caractères maximum)' });
  }

  try {
    const { data: profile, error: profileErr } = await supabase
      .from('profiles')
      .select('blood_type, blood_type_status, blood_type_proof_path, is_test_account')
      .eq('id', userId)
      .maybeSingle();
    if (profileErr) throw profileErr;
    if (!profile || profile.blood_type_status !== 'pending') {
      return res.status(409).json({ error: 'Ce dossier a déjà été traité' });
    }
    if (mustScopeToTestProfiles() && !profile.is_test_account) return sendUnavailable(res);

    const patch = decision === 'approved'
      ? {
          blood_type_status: 'verified',
          blood_type_verified_at: new Date().toISOString(),
          blood_type_verified_by: req.user.id,
          blood_type_last_rejection_code: null,
          blood_type_last_rejection_note: null,
          blood_type_last_rejection_at: null,
        }
      : {
          blood_type_status: 'declared',
          blood_type_verified_at: null,
          blood_type_verified_by: null,
          blood_type_last_rejection_code: reasonCode,
          blood_type_last_rejection_note: reasonNote || null,
          blood_type_last_rejection_at: new Date().toISOString(),
        };

    // Écriture CONDITIONNELLE (eq blood_type_status 'pending' en plus de
    // l'id) : si deux médecins (ou un double clic) décident en même temps,
    // un seul gagne — l'autre appel ne matche plus aucune ligne et reçoit
    // 409, jamais une seconde décision silencieuse sur le même dossier.
    const { data: updated, error: updateErr } = await supabase
      .from('profiles')
      .update(patch)
      .eq('id', userId)
      .eq('blood_type_status', 'pending')
      .select()
      .maybeSingle();
    if (updateErr) throw updateErr;
    if (!updated) return res.status(409).json({ error: 'Ce dossier a déjà été traité' });

    // Audit + notification : échec non bloquant (même convention que
    // routes/sos.js pour les notifications) — la décision elle-même est
    // déjà actée de façon irréversible par l'update conditionnel ci-dessus ;
    // revenir en arrière ici rouvrirait exactement le risque de course que
    // cet update visait à éliminer. Seul l'événement 'viewed' (ci-dessus)
    // est en échec fermé, pas la décision finale.
    const { error: logErr } = await supabase.from('blood_type_review_log').insert({
      user_id: userId,
      doctor_id: req.user.id,
      event_type: decision === 'approved' ? 'approved' : 'rejected',
      blood_type_declared: profile.blood_type || '',
      proof_path: profile.blood_type_proof_path,
      reason_code: decision === 'rejected' ? reasonCode : null,
      reason_note: decision === 'rejected' ? (reasonNote || null) : null,
    });
    if (logErr) console.error('[pro] journal d\'audit (décision) échoué pour', userId, ':', logErr.message);

    const { error: notifErr } = await supabase.from('notifications').insert({
      user_id: userId,
      type: decision === 'approved' ? 'blood_type_verified' : 'blood_type_rejected',
      from_user: 'Sauv\'Moi',
      message: decision === 'approved'
        ? 'Votre groupe sanguin a été vérifié par un médecin.'
        : 'Votre justificatif de groupe sanguin a été refusé.',
    });
    if (notifErr) console.error('[pro] notification non enregistrée pour', userId, ':', notifErr.message);

    res.json({ ok: true, bloodTypeStatus: updated.blood_type_status });
  } catch (e) {
    console.error('[pro] décision groupe sanguin échouée pour', userId, ':', e.message);
    res.status(500).json({ error: 'Décision non enregistrée' });
  }
});

// ─── Profil du médecin connecté ─────────────────────────────────────────────
// Corrige le libellé « Connecté en tant que » vide côté /pro (lot 17) :
// POST /api/auth/login renvoie le profil CITOYEN (profiles.name), pas
// doctors.full_name — un compte médecin n'a généralement pas de ligne
// profiles exploitable. Cette route est la seule source de full_name pour
// le frontend. decisionsToday ne nécessite aucun scope test-profils
// supplémentaire : un médecin de test ne peut déjà décider QUE sur des
// profils de test (imposé à l'écriture par POST /decision), donc ses
// lignes de journal sont structurellement déjà scopées.
router.get('/pro/me', requireAuth, requireDoctor, queueLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  if (!isFeatureEnabledForDoctor(req.doctor)) return sendUnavailable(res);
  try {
    const { data: logs, error } = await supabase
      .from('blood_type_review_log')
      .select('*')
      .eq('doctor_id', req.user.id);
    if (error) throw error;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const decisionsToday = (logs || []).filter((l) =>
      (l.event_type === 'approved' || l.event_type === 'rejected') && new Date(l.created_at) >= todayStart
    ).length;
    res.json({ fullName: req.doctor.full_name || '', decisionsToday });
  } catch (e) {
    console.error('[pro] profil médecin échoué pour', req.user.id, ':', e.message);
    res.status(500).json({ error: 'Profil indisponible' });
  }
});

// ─── Historique des décisions ───────────────────────────────────────────────
// Pagination/filtrage faits EN MÉMOIRE applicative (pas de .range() côté
// PostgREST) : journal d'audit à échelle pilote, pas de volume justifiant
// une optimisation DB ici — voir CLAUDE.md, Décisions techniques, lot 17.
// Colonnes de réponse explicites (jamais proof_path ni aucune URL), noms
// résolus par jointure applicative (profiles.name / doctors.full_name via
// .in(), pas une jointure SQL) plutôt qu'une migration de schéma.
const HISTORY_PAGE_SIZE = 20;

router.get('/pro/history', requireAuth, requireDoctor, queueLimiter, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Pragma', 'no-cache');
  if (!isFeatureEnabledForDoctor(req.doctor)) return sendUnavailable(res);

  const filter = req.query.filter;
  if (filter !== undefined && filter !== 'approved' && filter !== 'rejected') {
    return res.status(400).json({ error: 'Filtre invalide' });
  }
  const pageParsed = parseInt(req.query.page, 10);
  const page = Number.isFinite(pageParsed) && pageParsed >= 1 ? pageParsed : 1;

  try {
    const { data: allLogs, error: logErr } = await supabase
      .from('blood_type_review_log')
      .select('*')
      .order('created_at', { ascending: false });
    if (logErr) throw logErr;

    // 'viewed' n'est jamais une décision — exclu avant tout filtre/pagination.
    let rows = (allLogs || []).filter((l) => l.event_type === 'approved' || l.event_type === 'rejected');
    if (filter) rows = rows.filter((l) => l.event_type === filter);

    if (mustScopeToTestProfiles()) {
      const { data: testProfiles, error: tpErr } = await supabase
        .from('profiles')
        .select('id')
        .eq('is_test_account', true);
      if (tpErr) throw tpErr;
      const testIds = new Set((testProfiles || []).map((p) => p.id));
      rows = rows.filter((l) => testIds.has(l.user_id));
    }

    const total = rows.length;
    const start = (page - 1) * HISTORY_PAGE_SIZE;
    const pageRows = rows.slice(start, start + HISTORY_PAGE_SIZE);

    const userIds = [...new Set(pageRows.map((r) => r.user_id))];
    const doctorIds = [...new Set(pageRows.map((r) => r.doctor_id))];
    const [{ data: profiles, error: profErr }, { data: doctorsRows, error: docErr }] = await Promise.all([
      userIds.length
        ? supabase.from('profiles').select('id, name').in('id', userIds)
        : Promise.resolve({ data: [], error: null }),
      doctorIds.length
        ? supabase.from('doctors').select('user_id, full_name').in('user_id', doctorIds)
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (profErr) throw profErr;
    if (docErr) throw docErr;
    const nameById = new Map((profiles || []).map((p) => [p.id, p.name || '']));
    const doctorNameById = new Map((doctorsRows || []).map((d) => [d.user_id, d.full_name || '']));

    res.json({
      page, pageSize: HISTORY_PAGE_SIZE, total,
      items: pageRows.map((r) => ({
        id: r.id,
        date: r.created_at,
        name: nameById.get(r.user_id) || '',
        bloodType: r.blood_type_declared || '',
        decision: r.event_type,
        reasonCode: r.reason_code || null,
        reasonNote: r.reason_note || null,
        doctorName: doctorNameById.get(r.doctor_id) || '',
      })),
    });
  } catch (e) {
    console.error('[pro] historique échoué :', e.message);
    res.status(500).json({ error: 'Historique indisponible' });
  }
});

export default router;
