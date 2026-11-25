// Cycle E1 — zone devinée d'après l'adresse : nom de quartier, client connu, IA (simulée, réponse limitée à la liste),
// liste des zones par l'API boutique, commande API sans zone, droits et isolation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, Client } from '../helpers/api-client.js';
import { setup } from '../helpers/scenario.js';
import { zoneInText, norm } from '../../server/zone-ai.js';

/** IA simulée (Workers AI) : répond selon le texte de l'adresse. */
function fakeAI(pick) {
  const calls = { run: 0 };
  return { calls, run: async (_m, { messages }) => {
    calls.run++;
    const items = JSON.parse(messages.at(-1).content);
    return { response: JSON.stringify({ answers: items.map((x) => ({ i: x.i, ...pick(x) })) }) };
  } };
}

test('repérage du quartier dans le texte : sans accents, mot entier, le plus long gagne', () => {
  const zones = [{ name: 'Yoff' }, { name: 'Grand Yoff' }, { name: 'Fann' }, { name: 'Cité Keur Gorgui' }];
  assert.equal(norm('Cité  KEUR-Gorgui'), 'cite keur gorgui');
  assert.equal(zoneInText(zones, 'Villa 12, grand yoff, derrière la mosquée')?.name, 'Grand Yoff');
  assert.equal(zoneInText(zones, 'Yoff Layène')?.name, 'Yoff');
  assert.equal(zoneInText(zones, null, 'cite keur gorgui, immeuble bleu')?.name, 'Cité Keur Gorgui');
  assert.equal(zoneInText(zones, 'Fanny boutique'), null, 'mot entier seulement');
  assert.equal(zoneInText(zones, '', null), null);
});

test('zone devinée : adresse, client connu, IA, refus sans réponse sûre', async () => {
  const env = makeEnv();
  env.AI = fakeAI((x) => (/aéroport/i.test(x.adresse) ? { zone: 'Yoff', confidence: 0.9 }
    : /cimetière/i.test(x.adresse) ? { zone: 'Lune', confidence: 0.99 }
      : /stade/i.test(x.adresse) ? { zone: 'Fann', confidence: 0.3 } : { zone: null, confidence: 0 }));
  const S = await setup(env);
  const items = [{ product_id: S.P.rice, quantity: 1 }];

  // 1. quartier écrit dans l'adresse : pas d'appel à l'IA
  let g = await S.support.rpc('lg_guess_zone', { p_phone: '771112233', p_address: 'Villa 4, Grand Yoff', p_landmark: '' });
  assert.deepEqual([g.zone, g.source, env.AI.calls.run], ['Grand Yoff', 'adresse', 0]);
  // 2. IA : proposition retenue seulement si elle est dans la liste et sûre
  g = await S.support.rpc('lg_guess_zone', { p_address: 'Près de l\'ancien aéroport', p_landmark: 'station Total' });
  assert.deepEqual([g.zone, g.source], ['Yoff', 'ia']);
  g = await S.support.rpc('lg_guess_zone', { p_address: 'Derrière le cimetière' });
  assert.deepEqual([g.zone, g.source], [null, null], 'zone inventée ignorée');
  g = await S.support.rpc('lg_guess_zone', { p_address: 'À côté du stade' });
  assert.equal(g.zone, null, 'réponse peu sûre ignorée');
  assert.equal(await S.support.rpcError('lg_guess_zone', { p_phone: '771112233' }), 'missing_address');
  assert.equal(await S.driver.rpcError('lg_guess_zone', { p_address: 'Grand Yoff' }), 'forbidden');

  // 3. client connu : sa zone habituelle, sauf si l'adresse en nomme une autre
  await S.support.rpc('lg_order_create', { p_customer: { name: 'Awa', phone: '776665544', address: 'Villa 9' }, p_zone: 'Fann', p_items: items, p_payment_method: 'prepaid' });
  g = await S.support.rpc('lg_guess_zone', { p_phone: '77 666 55 44', p_address: 'Même adresse que d\'habitude' });
  assert.deepEqual([g.zone, g.source], ['Fann', 'client']);
  g = await S.support.rpc('lg_guess_zone', { p_phone: '776665544', p_address: 'Nouvel appartement à Yoff' });
  assert.deepEqual([g.zone, g.source], ['Yoff', 'adresse']);

  // 4. sans IA configurée : les règles marchent, l'IA est sautée sans erreur
  const runs = env.AI.calls.run; delete env.AI;
  g = await S.support.rpc('lg_guess_zone', { p_address: 'Près de l\'ancien aéroport' });
  assert.deepEqual([g.zone, g.source], [null, null]);
  assert.equal(runs, 3);
});

test('API boutique : zones et prix, commande sans zone devinée, isolation', async () => {
  const env = makeEnv();
  env.AI = fakeAI((x) => (/aéroport/i.test(x.adresse) ? { zone: 'Yoff', confidence: 0.85 } : { zone: null, confidence: 0 }));
  const S = await setup(env);
  const k = await S.admin.rpc('lg_api_key_create', { p_name: 'My shop' });
  const site = new Client(env);
  const auth = { authorization: `Bearer ${k.key}` };

  const z = await site.req('GET', '/api/v1/zones', undefined, auth);
  assert.equal(z.status, 200);
  const yoff = z.data.zones.find((x) => x.name === 'Yoff');
  assert.deepEqual([yoff.price_fcfa, yoff.city], [1500, 'Dakar']);
  assert.equal((await site.req('GET', '/api/v1/zones')).status, 401);

  const items = [{ name: 'Riz 5 kg', quantity: 1, unit_price_fcfa: 5000 }];
  const base = { customer: { name: 'Fatou', phone: '771234567' }, items, payment_method: 'cod' };
  const named = await site.req('POST', '/api/v1/orders', { ...base, external_ref: 'MS-1', customer: { ...base.customer, address: 'Fann Résidence, villa 3' } }, auth);
  assert.equal(named.status, 201, JSON.stringify(named.data));
  assert.deepEqual([named.data.zone, named.data.zone_source], ['Fann', 'adresse']);
  const ia = await site.req('POST', '/api/v1/orders', { ...base, external_ref: 'MS-2', customer: { ...base.customer, phone: '789990000', address: 'Près de l\'ancien aéroport' } }, auth);
  assert.deepEqual([ia.status, ia.data.zone, ia.data.zone_source], [201, 'Yoff', 'ia']);
  const given = await site.req('POST', '/api/v1/orders', { ...base, external_ref: 'MS-3', zone: 'Fann' }, auth);
  assert.deepEqual([given.data.zone, given.data.zone_source], ['Fann', null]);
  const lost = await site.req('POST', '/api/v1/orders', { ...base, external_ref: 'MS-4', customer: { ...base.customer, phone: '701110000', address: 'Quelque part' } }, auth);
  assert.deepEqual([lost.status, lost.data.error], [400, 'unknown_zone']);

  // une autre entreprise : ses propres zones (aucune), et la clé de la première ne lui sert à rien
  const b = new Client(env); await b.register('bob@rapide.sn', { company: 'Rapide' });
  const kb = await b.rpc('lg_api_key_create', { p_name: 'Site' });
  assert.deepEqual((await site.req('GET', '/api/v1/zones', undefined, { authorization: `Bearer ${kb.key}` })).data.zones, []);
  // le client connu de la première entreprise n'aide pas la seconde
  const g = await b.rpc('lg_guess_zone', { p_phone: '771234567', p_address: 'Villa 3' });
  assert.equal(g.zone, null);
});
