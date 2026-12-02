// Both credential paths, with fakes only: no network, no real keys.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHubspotTransport, getResendCredentials, describeCredentials, hostName } = require('../credentials');

function fakeFetch(response = { ok: true, status: 200, json: async () => ({}) }) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, init }); return response; };
  fn.calls = calls;
  return fn;
}

test('HubSpot: HUBSPOT_ACCESS_TOKEN set calls api.hubapi.com with a bearer token, never the connector', async () => {
  const fetchImpl = fakeFetch();
  let connectorMade = false;
  const t = createHubspotTransport({
    env: { HUBSPOT_ACCESS_TOKEN: 'pat-fake-123' },
    fetchImpl,
    connectorsFactory: () => { connectorMade = true; return {}; },
  });
  assert.equal(t.mode, 'direct');
  await t.request('/crm/v3/objects/contacts/search', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
  assert.equal(connectorMade, false);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://api.hubapi.com/crm/v3/objects/contacts/search');
  assert.equal(fetchImpl.calls[0].init.method, 'POST');
  assert.equal(fetchImpl.calls[0].init.body, '{}');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, 'Bearer pat-fake-123');
  assert.equal(fetchImpl.calls[0].init.headers['Content-Type'], 'application/json');
});

test('HubSpot: no token goes through connectors.proxy("hubspot", path, options) exactly as before', async () => {
  const proxied = [];
  const fakeConnectors = { proxy: async (name, path, opts) => { proxied.push({ name, path, opts }); return { ok: true }; } };
  const fetchImpl = fakeFetch();
  const t = createHubspotTransport({ env: { HUBSPOT_ACCESS_TOKEN: '  ' }, fetchImpl, connectorsFactory: () => fakeConnectors });
  assert.equal(t.mode, 'replit-connector');
  const opts = { method: 'PATCH', body: '{"a":1}', headers: { 'Content-Type': 'application/json' } };
  await t.request('/crm/v3/objects/contacts/1', opts);
  assert.deepEqual(proxied, [{ name: 'hubspot', path: '/crm/v3/objects/contacts/1', opts }]);
  assert.equal(fetchImpl.calls.length, 0);
});

test('Resend: RESEND_API_KEY set is used as is, the Connectors API is not called', async () => {
  const fetchImpl = fakeFetch();
  const creds = await getResendCredentials({ env: { RESEND_API_KEY: 're_fake_key', REPLIT_CONNECTORS_HOSTNAME: 'connectors.example' , REPL_IDENTITY: 'x' }, fetchImpl });
  assert.equal(creds.apiKey, 're_fake_key');
  assert.equal(creds.source, 'env');
  assert.equal(fetchImpl.calls.length, 0);
});

test('Resend: no key asks the Replit Connectors API with the repl identity, as before', async () => {
  const fetchImpl = fakeFetch({ ok: true, status: 200, json: async () => ({ items: [{ settings: { api_key: 're_from_connector', from_email: 'office@example.test' } }] }) });
  const creds = await getResendCredentials({ env: { REPLIT_CONNECTORS_HOSTNAME: 'connectors.example', REPL_IDENTITY: 'ident' }, fetchImpl });
  assert.equal(creds.apiKey, 're_from_connector');
  assert.equal(creds.fromEmail, 'office@example.test');
  assert.equal(creds.source, 'replit-connector');
  assert.equal(fetchImpl.calls[0].url, 'https://connectors.example/api/v2/connection?include_secrets=true&connector_names=resend');
  assert.equal(fetchImpl.calls[0].init.headers['X-Replit-Token'], 'repl ident');
});

test('Resend: a deployment uses WEB_REPL_RENEWAL as before', async () => {
  const fetchImpl = fakeFetch({ ok: true, status: 200, json: async () => ({ items: [{ settings: { api_key: 'k' } }] }) });
  await getResendCredentials({ env: { REPLIT_CONNECTORS_HOSTNAME: 'h.example', WEB_REPL_RENEWAL: 'renew' }, fetchImpl });
  assert.equal(fetchImpl.calls[0].init.headers['X-Replit-Token'], 'depl renew');
});

test('Resend: neither a key nor Replit identity fails loudly', async () => {
  await assert.rejects(getResendCredentials({ env: {}, fetchImpl: fakeFetch() }), /Replit connector token not found/);
});

test('startup line names the host and the sources, never values', () => {
  const line = describeCredentials({ FLY_APP_NAME: 'ce-web-leads', FLY_REGION: 'sjc', HUBSPOT_ACCESS_TOKEN: 'pat-secret', RESEND_API_KEY: 're_secret' });
  assert.match(line, /host=fly \(ce-web-leads, sjc\)/);
  assert.match(line, /HubSpot via HUBSPOT_ACCESS_TOKEN/);
  assert.doesNotMatch(line, /secret/);
  assert.equal(hostName({ REPLIT_DEPLOYMENT: '1' }), 'replit');
  assert.match(describeCredentials({ REPL_ID: 'x' }), /Replit HubSpot connector.*Replit Resend connector/);
});

test('LEAD_ROUTER_JOBS_PAUSED: unset means jobs run (today), true pauses them', () => {
  const { jobsPaused } = require('../credentials');
  assert.equal(jobsPaused({}), false);
  assert.equal(jobsPaused({ LEAD_ROUTER_JOBS_PAUSED: 'true' }), true);
  assert.equal(jobsPaused({ LEAD_ROUTER_JOBS_PAUSED: '0' }), false);
  assert.match(describeCredentials({ LEAD_ROUTER_JOBS_PAUSED: 'yes' }), /background jobs PAUSED/);
});
