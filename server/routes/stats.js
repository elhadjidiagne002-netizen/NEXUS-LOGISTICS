// GET /api/stats-groupe — chiffres de NEXUS Logistics pour le résumé quotidien commun du groupe NEXUS
// (dépôt nexus-market : functions/_lib/rapport-groupe.js, variable GROUPE_SOURCES).
// Authentification : Authorization: Bearer <GROUPE_TOKEN> (variable du projet, 24 caractères au moins).
// Réponse : { lignes: [{ libelle, valeur }], alertes: [] } — des comptes et des montants seulement,
// jamais de nom, d'e-mail ni de téléphone. Lecture seule, une requête D1.
import { HttpError, json } from '../http.js';
import { sha256Hex } from '../crypto.js';

const FCFA = (n) => `${Math.round(Number(n) || 0).toLocaleString('fr-FR').replace(/\s/g, ' ')} FCFA`;

export async function statsGroupe(env, now = new Date()) {
  const d1 = new Date(now.getTime() - 86400000).toISOString();
  const d7 = new Date(now.getTime() - 7 * 86400000).toISOString();
  const s = (await env.DB.prepare(`SELECT
      (SELECT count(*) FROM companies WHERE created_at >= ?1) AS entreprises,
      (SELECT count(*) FROM companies WHERE plan = 'pro' AND (plan_until IS NULL OR plan_until > ?3)) AS payantes,
      (SELECT count(*) FROM orders WHERE created_at >= ?1) AS commandes,
      (SELECT count(*) FROM orders WHERE status = 'delivered' AND delivered_at >= ?1) AS livrees,
      (SELECT coalesce(sum(total_fcfa), 0) FROM orders WHERE status = 'delivered' AND delivered_at >= ?1) AS montant,
      (SELECT count(*) FROM orders WHERE status IN ('pending', 'processing') AND created_at < ?2) AS en_retard,
      (SELECT count(*) FROM plan_payments WHERE status = 'pending') AS paiements,
      (SELECT count(*) FROM outbox WHERE status = 'failed' AND created_at >= ?1) AS messages_rates`)
    .bind(d1, d7, now.toISOString()).first()) || {};
  const n = (k) => Number(s[k]) || 0;
  const lignes = [
    { libelle: 'Nouvelles entreprises', valeur: n('entreprises') },
    { libelle: 'Entreprises payantes', valeur: n('payantes') },
    { libelle: 'Commandes reçues', valeur: n('commandes') },
    { libelle: 'Commandes livrées', valeur: n('livrees') },
    { libelle: 'Montant livré', valeur: FCFA(s.montant) },
  ];
  const alertes = [];
  if (n('paiements')) alertes.push(`${n('paiements')} paiement(s) d'abonnement à valider (Wave / Orange Money).`);
  if (n('en_retard')) alertes.push(`${n('en_retard')} commande(s) en attente depuis plus de 7 jours.`);
  if (n('messages_rates')) alertes.push(`${n('messages_rates')} message(s) aux clients en échec sur 24 h.`);
  return { lignes, alertes };
}

export async function get(request, env) {
  const attendu = String(env.GROUPE_TOKEN || '');
  if (attendu.length < 24) throw new HttpError(503, 'GROUPE_TOKEN non configuré.', 'no_token');
  const h = request.headers.get('authorization') || '';
  const donne = h.startsWith('Bearer ') ? h.slice(7) : '';
  // Comparaison des empreintes : durée indépendante du contenu du jeton.
  if (!donne || (await sha256Hex(donne)) !== (await sha256Hex(attendu))) throw new HttpError(401, 'Non autorisé.', 'unauthorized');
  return json(await statsGroupe(env));
}
