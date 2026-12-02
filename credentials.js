// Where the HubSpot and Resend credentials come from, and the background-jobs switch, so the same
// code runs on Replit and on Fly.
//
// - HUBSPOT_ACCESS_TOKEN set: call https://api.hubapi.com directly with that private-app token.
//   Not set: go through the Replit HubSpot connector (connectors.proxy("hubspot", ...)), as before.
// - RESEND_API_KEY set: use that key. Not set: ask the Replit Connectors API for the Resend
//   connection's key (REPLIT_CONNECTORS_HOSTNAME + REPL_IDENTITY / WEB_REPL_RENEWAL), as before.
//
// On Replit nothing changes as long as those two variables stay unset there.

const HUBSPOT_API_BASE = 'https://api.hubapi.com';

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

function defaultConnectorsFactory() {
  const { ReplitConnectors } = require('@replit/connectors-sdk');
  return new ReplitConnectors();
}

/**
 * Returns { mode, request(path, { method, body, headers }) } where request resolves to a fetch
 * Response. mode is "direct" (HUBSPOT_ACCESS_TOKEN) or "replit-connector".
 */
function createHubspotTransport({ env = process.env, fetchImpl, connectorsFactory = defaultConnectorsFactory } = {}) {
  const token = clean(env.HUBSPOT_ACCESS_TOKEN);
  if (token) {
    return {
      mode: 'direct',
      request(path, options = {}) {
        const doFetch = fetchImpl || globalThis.fetch;
        const url = HUBSPOT_API_BASE + (path.startsWith('/') ? path : '/' + path);
        return doFetch(url, {
          ...options,
          headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
        });
      },
    };
  }
  let connectors;
  return {
    mode: 'replit-connector',
    request(path, options = {}) {
      if (!connectors) connectors = connectorsFactory();
      return connectors.proxy('hubspot', path, options);
    },
  };
}

/** { apiKey, fromEmail, source } where source is "env" or "replit-connector". */
async function getResendCredentials({ env = process.env, fetchImpl } = {}) {
  const directKey = clean(env.RESEND_API_KEY);
  if (directKey) {
    return { apiKey: directKey, fromEmail: clean(env.RESEND_FROM_EMAIL) || undefined, source: 'env' };
  }

  const hostname = env.REPLIT_CONNECTORS_HOSTNAME;
  const xReplitToken = env.REPL_IDENTITY
    ? 'repl ' + env.REPL_IDENTITY
    : env.WEB_REPL_RENEWAL
    ? 'depl ' + env.WEB_REPL_RENEWAL
    : null;

  if (!xReplitToken || !hostname) {
    throw new Error('Replit connector token not found (and RESEND_API_KEY is not set)');
  }

  const doFetch = fetchImpl || globalThis.fetch;
  const res = await doFetch(
    'https://' + hostname + '/api/v2/connection?include_secrets=true&connector_names=resend',
    {
      headers: {
        'Accept': 'application/json',
        'X-Replit-Token': xReplitToken,
      },
    }
  );

  if (!res.ok) {
    throw new Error(`Resend connector API returned ${res.status}`);
  }

  const data = await res.json();
  const connection = data.items?.[0];

  if (!connection || !connection.settings.api_key) {
    throw new Error('Resend not connected');
  }
  return { apiKey: connection.settings.api_key, fromEmail: connection.settings.from_email, source: 'replit-connector' };
}

/** Which host this process runs on, for the startup log line. */
function hostName(env = process.env) {
  if (env.FLY_APP_NAME) return `fly (${env.FLY_APP_NAME}${env.FLY_REGION ? ', ' + env.FLY_REGION : ''})`;
  if (env.REPLIT_DEPLOYMENT || env.REPL_ID) return 'replit';
  return 'other';
}

const truthy = (v) => ['1', 'true', 'yes', 'on'].includes(clean(String(v ?? '')).toLowerCase());

/**
 * LEAD_ROUTER_JOBS_PAUSED=true stops the two background jobs (the 5-minute expired-lead sweep and
 * the 9 am / 5 pm error report) on this copy. Webhooks are still handled. Used during a move between
 * hosts so two copies sharing one database never sweep the same lead twice. Unset: jobs run, as before.
 */
function jobsPaused(env = process.env) {
  return truthy(env.LEAD_ROUTER_JOBS_PAUSED);
}

/** One line naming where each credential comes from. Names only, never values. */
function describeCredentials(env = process.env) {
  const hubspot = clean(env.HUBSPOT_ACCESS_TOKEN) ? 'HUBSPOT_ACCESS_TOKEN' : 'Replit HubSpot connector';
  const resend = clean(env.RESEND_API_KEY) ? 'RESEND_API_KEY' : 'Replit Resend connector';
  const jobs = jobsPaused(env) ? 'background jobs PAUSED (LEAD_ROUTER_JOBS_PAUSED)' : 'background jobs on';
  return `[startup] host=${hostName(env)}; HubSpot via ${hubspot}; Resend via ${resend}; ${jobs}`;
}

module.exports = { createHubspotTransport, getResendCredentials, describeCredentials, hostName, jobsPaused, HUBSPOT_API_BASE };
