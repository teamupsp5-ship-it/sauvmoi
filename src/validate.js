// src/validate.js — validation manuelle légère des entrées utilisateur.
// Pas de zod/joi : projet sans bundler, dépendances backend minimales par
// convention (voir CLAUDE.md) ; le besoin ici (quelques types/longueurs/
// formats sur un nombre borné de routes) ne justifie pas une librairie de
// schémas complète.

export function isNonEmptyString(v, maxLen = Infinity) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

// Un champ optionnel : absent/null accepté, sinon doit être une string dans
// la longueur autorisée (chaîne vide acceptée — "efface le champ").
export function isOptionalString(v, maxLen = Infinity) {
  return v === undefined || v === null || (typeof v === 'string' && v.length <= maxLen);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isValidEmail(v) {
  return typeof v === 'string' && v.length <= 254 && EMAIL_RE.test(v);
}

// Volontairement permissif sur le format (indicatifs internationaux,
// espaces, tirets, parenthèses) — le but est de rejeter du texte
// arbitraire, pas d'imposer un format E.164 strict que la démo terrain
// (numéros ivoiriens saisis à la main) ne respecte pas forcément.
const PHONE_RE = /^[+0-9\s().-]{6,20}$/;
export function isValidPhone(v) {
  return typeof v === 'string' && PHONE_RE.test(v);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidIsoDate(v) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(v);
  return !isNaN(d.getTime());
}

// Une date de naissance dans le FUTUR est toujours une erreur de saisie —
// contrairement à une date très récente (un nourrisson est un profil
// légitime pour cette application, jamais à rejeter). Comparaison de
// chaînes YYYY-MM-DD (ordre lexicographique = ordre chronologique pour ce
// format, zéro-paddé) plutôt que d'objets Date, pour éviter tout écart
// d'horodatage exact entre la date envoyée (minuit local) et `now` côté
// serveur. Suppose `v` déjà validé par isValidIsoDate() par l'appelant.
export function isNotFutureDate(v) {
  if (!isValidIsoDate(v)) return false;
  const todayStr = new Date().toISOString().slice(0, 10);
  return v <= todayStr;
}

export function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function isValidLatLng(lat, lng) {
  return isFiniteNumber(lat) && isFiniteNumber(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

// data:<mime>;base64,<...> — taille approximée depuis la longueur base64
// (4 caractères encodent 3 octets) sans jamais décoder la chaîne entière en
// mémoire pour mesurer. Générique : partagée par validateImageDataUrl
// (photo de profil) et validateProofDataUrl (justificatif de groupe
// sanguin, lot 16b — images seulement depuis ce lot, le PDF a été retiré :
// pas de lecteur PDF côté médecin en v1, et un <img> reste plus simple à
// examiner rapidement qu'un PDF).
const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'];

function validateDataUrl(dataUrl, allowedMimes, maxBytes, label) {
  if (typeof dataUrl !== 'string') return { ok: false, error: `Format de ${label} invalide` };
  const m = /^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return { ok: false, error: `Format de ${label} invalide (data URL attendue)` };
  const [, mime, b64] = m;
  if (!allowedMimes.includes(mime.toLowerCase())) {
    return { ok: false, error: `Type de ${label} non autorisé (${mime}) — ${allowedMimes.join(', ')} uniquement` };
  }
  const approxBytes = Math.floor((b64.length * 3) / 4);
  if (approxBytes > maxBytes) {
    return { ok: false, error: `Fichier trop volumineux (max ${Math.round(maxBytes / (1024 * 1024))} Mo)` };
  }
  return { ok: true, mime: mime.toLowerCase(), bytes: approxBytes };
}

export function validateImageDataUrl(dataUrl, maxBytes) {
  return validateDataUrl(dataUrl, ALLOWED_IMAGE_MIME, maxBytes, 'image');
}

// Justificatif de groupe sanguin (lot 8, images seulement depuis le lot 16b) :
// même validation que validateImageDataUrl — fonction distincte conservée
// pour que le message d'erreur et l'appelant restent explicites ("justificatif"
// plutôt que "image") même si la whitelist MIME est désormais identique.
export function validateProofDataUrl(dataUrl, maxBytes) {
  return validateDataUrl(dataUrl, ALLOWED_IMAGE_MIME, maxBytes, 'justificatif');
}

// Vérifie que les premiers octets du fichier DÉCODÉ correspondent
// réellement au type MIME déclaré par la data URL (lot 16b) — jusqu'ici, un
// en-tête "data:image/jpeg;base64,..." falsifié sur un fichier qui n'en est
// pas un passait la validation sans qu'aucune donnée réelle ne soit
// inspectée. Signatures ("magic bytes") des 3 formats autorisés :
//   JPEG  FF D8 FF
//   PNG   89 50 4E 47 0D 0A 1A 0A
//   WEBP  "RIFF" (octets 0-3) + "WEBP" (octets 8-11)
// `buffer` : à fournir déjà décodé par l'appelant (qui le décode de toute
// façon pour l'upload réel juste après) — pas de décodage supplémentaire
// ici.
function sniffImageMime(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return 'image/jpeg';
  if (
    buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47
    && buffer[4] === 0x0D && buffer[5] === 0x0A && buffer[6] === 0x1A && buffer[7] === 0x0A
  ) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function validateImageFileBytes(buffer, declaredMime) {
  const sniffed = sniffImageMime(buffer);
  if (!sniffed || sniffed !== declaredMime) {
    return { ok: false, error: 'Le contenu du fichier ne correspond pas au type déclaré' };
  }
  return { ok: true };
}

// Rejette tout champ de premier niveau absent de `allowed` — whitelist
// explicite plutôt que de compter sur le fait qu'une route ne LIT jamais un
// champ non prévu (fragile si un futur `...body` est ajouté par erreur).
export function rejectUnknownFields(body, allowed) {
  const unknown = Object.keys(body || {}).filter((k) => !allowed.includes(k));
  return unknown.length ? unknown : null;
}
