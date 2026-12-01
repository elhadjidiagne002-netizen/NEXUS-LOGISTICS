// GET /api/stats-groupe : chiffres pour le résumé quotidien du groupe NEXUS (nexus-market).
// Jeton obligatoire, comptes seulement (aucune donnée personnelle), alertes de ce qui attend l'admin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv } from '../helpers/api-client.js';
import { setup } from '../helpers/scenario.js';
import { handle } from '../../server/app.js';

const TOKEN = 'g'.repeat(32);
const appel = (env, h) => handle(new Request('https://logistique.test/api/stats-groupe', { headers: h ? { authorization: h } : {} }), env);

test('stats-groupe : jeton absent, trop court ou faux refusé', async () => {
  const env = makeEnv();
  assert.equal((await appel(env, `Bearer ${TOKEN}`)).status, 503);
  env.GROUPE_TOKEN = 'court';
  assert.equal((await appel(env, `Bearer ${TOKEN}`)).status, 503);
  env.GROUPE_TOKEN = TOKEN;
  assert.equal((await appel(env)).status, 401);
  assert.equal((await appel(env, 'Bearer faux')).status, 401);
});

test('stats-groupe : lignes et alertes, sans nom ni téléphone', async () => {
  const env = makeEnv(); await setup(env);
  env.GROUPE_TOKEN = TOKEN;
  await env.DB.prepare("INSERT INTO plan_payments (id, company_id, months, amount_fcfa, method, ref, status) SELECT 'pp1', id, 1, 10000, 'wave', 'REF-1', 'pending' FROM companies LIMIT 1").run();
  const r = await appel(env, `Bearer ${TOKEN}`);
  assert.equal(r.status, 200);
  const s = await r.json();
  const v = Object.fromEntries(s.lignes.map((l) => [l.libelle, l.valeur]));
  assert.ok(v['Nouvelles entreprises'] >= 1, 'l\'entreprise du scénario vient d\'être créée');
  assert.equal(typeof v['Commandes reçues'], 'number');
  assert.match(v['Montant livré'], /FCFA$/);
  assert.ok(s.alertes.some((a) => /paiement\(s\) d'abonnement/.test(a)));
  assert.ok(!/@|\+221|77\d{7}/.test(JSON.stringify(s)), 'aucune donnée personnelle');
});
