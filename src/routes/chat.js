import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { get, save, uid } from '../store.js';
import { generateReply } from '../ai.js';
import { isNonEmptyString, isOptionalString } from '../validate.js';
import { requireAuth } from './auth.js';

const router = Router();

const MAX_MESSAGE_LEN = 2000;

// Décision produit : le chat IA exige désormais un compte (requireAuth
// ci-dessous). Combiné à un CORS ouvert, cette route était auparavant
// appelable en boucle depuis n'importe quel site sans authentification —
// coût direct (API Anthropic payante) et abus sans aucune limite.
//
// Limite par utilisateur authentifié plutôt que par IP (keyGenerator lit
// req.user.id, posé par requireAuth qui s'exécute avant ce middleware) :
// plus juste qu'une IP partagée (réseau d'entreprise, NAT mobile...) et
// plus difficile à contourner qu'une IP puisqu'il faut un compte par
// tentative. Même convention que loginLimiter/registerLimiter
// (routes/auth.js) : express-rate-limit, message bilingue FR/EN.
//
// req.user est censé être TOUJOURS présent ici (requireAuth s'exécute
// avant et rejette sinon) — le `|| req.ip` n'est qu'un filet de sécurité
// pour un cas qui ne devrait jamais survenir. express-rate-limit ne peut
// pas le savoir statiquement : sans ipKeyGenerator(), un req.ip IPv6 brut
// n'est pas regroupé par sous-réseau, donc un client IPv6 pourrait changer
// d'adresse dans son bloc /64 pour contourner la limite à chaque requête —
// coût direct ici, cette route appelle l'API Claude (payante). Avertissement
// ERR_ERL_KEY_GEN_IPV6 résolu en enveloppant le repli avec ipKeyGenerator
// (regroupe par /56 par défaut, même comportement que le keyGenerator par
// défaut de la librairie — voir loginLimiter/registerLimiter, qui n'ont
// jamais eu ce défaut car ils utilisent ce défaut plutôt qu'un keyGenerator
// personnalisé).
const chatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id || ipKeyGenerator(req.ip),
  message: { error: 'Trop de messages envoyés. Réessayez dans quelques minutes. / Too many messages sent. Please try again in a few minutes.' },
});

// Rétention des conversations (lot 18-0) : purgée à chaque écriture, pas de
// tâche cron dédiée — ce store est un fichier JSON local au process
// (src/store.js), pas une base ; une purge à l'écriture suffit et évite
// d'ajouter un scheduler pour un store déjà minimal.
const CONVERSATION_RETENTION_DAYS = 30;
const CONVERSATION_RETENTION_MS = CONVERSATION_RETENTION_DAYS * 24 * 60 * 60 * 1000;

function purgeOldConversations(db) {
  const cutoff = Date.now() - CONVERSATION_RETENTION_MS;
  for (const [id, conv] of Object.entries(db.conversations)) {
    if (conv.updatedAt < cutoff) delete db.conversations[id];
  }
}

// POST /api/chat — envoie un message, reçoit la réponse IA. requireAuth
// avant chatLimiter : le keyGenerator du limiteur a besoin de req.user.id.
router.post('/chat', requireAuth, chatLimiter, async (req, res) => {
  const { message, lang = 'FR', conversationId } = req.body || {};
  if (!message) return res.status(400).json({ error: 'message requis' });
  if (!isNonEmptyString(message, MAX_MESSAGE_LEN)) {
    return res.status(400).json({ error: `Message trop long (${MAX_MESSAGE_LEN} caractères maximum)` });
  }
  if (!isOptionalString(conversationId, 100)) {
    return res.status(400).json({ error: 'Identifiant de conversation invalide' });
  }
  const safeLang = lang === 'EN' ? 'EN' : 'FR';

  const db = get();
  purgeOldConversations(db);

  // Propriété (lot 18-0) : une conversation n'appartient qu'à l'utilisateur
  // qui l'a créée (userId posé ci-dessous). Un conversationId qui ne
  // correspond à aucune conversation À SOI (introuvable, appartenant à un
  // autre compte, OU une conversation ancienne sans userId — legacy,
  // désormais inaccessible par construction) est traité EXACTEMENT comme
  // "pas d'id fourni" : on démarre une nouvelle conversation, sans jamais
  // lire ni transmettre à l'IA le contexte d'un autre utilisateur.
  let conv = conversationId && db.conversations[conversationId];
  if (conv && conv.userId !== req.user.id) conv = null;
  if (!conv) {
    const id = uid('conv');
    conv = { id, title: message.slice(0, 40), lang: safeLang, userId: req.user.id, messages: [], updatedAt: Date.now() };
    db.conversations[id] = conv;
  }

  conv.messages.push({ role: 'user', content: message, at: Date.now() });
  const ai = await generateReply(conv.messages, safeLang);
  conv.messages.push({ role: 'assistant', content: ai.reply, at: Date.now(), meta: ai });
  conv.updatedAt = Date.now();
  save();

  res.json({ conversationId: conv.id, ...ai });
});

export default router;
