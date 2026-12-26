'use strict';

const {
  LOCAL_CREDENTIAL_SOURCES,
  stripTrailingSlashes,
  originOf,
} = require('./S4HttpUtils');
const { S4HttpError, DESTINATION_NOT_CONFIGURED } = require('./S4HttpErrors');
const { resolveSapAuth } = require('./SapRequestContext');
const LOG = require('../../common/logger')('s4-client');

/**
 * Resolves the S/4HANA destination (see resolution order in S4HttpClient).
 * server.js registers the destination from S4_DESTINATION_URL. A failed lookup is logged and the same settings are
 * used directly. The signed-in user's SAP credentials replace the connection user's in both cases.
 *
 * @param {object} client - S4HttpClient instance
 * @param {object} [options]
 * @returns {Promise<object|null>} Cloud SDK destination, or null when nothing is configured
 */
async function resolveDestination(client, options = {}) {
  if (options.destination) return options.destination;

  const env = client._env;
  const sapAuth = resolveSapAuth({ ...options, env });

  const applySessionCredentials = (dest) => {
    if (!dest) return null;
    if (sapAuth.mode === 'session' || (sapAuth.mode === 'explicit' && sapAuth.username && sapAuth.password)) {
      return {
        ...dest,
        username: sapAuth.username,
        password: sapAuth.password,
        authentication: 'BasicAuthentication',
        ...(sapAuth.sapClient ? { sapClient: sapAuth.sapClient } : {})
      };
    }
    return dest;
  };

  try {
    const dest = client.destinationName ? await client._getDestination({
      destinationName: client.destinationName,
    }) : null;
    if (dest && dest.url) return applySessionCredentials(dest);
  } catch (err) {
    LOG.warn(`Lookup of S/4HANA destination '${client.destinationName}' failed (${err.message}); using local configuration.`);
  }

  if (env.S4_DESTINATION_URL) {
    return applySessionCredentials({
      url: stripTrailingSlashes(env.S4_DESTINATION_URL),
      username: env.S4_USERNAME,
      password: env.S4_PASSWORD,
      authentication: 'BasicAuthentication',
      ...(env.S4_CLIENT ? { sapClient: String(env.S4_CLIENT) } : {}),
    });
  }

  const requires = client._cdsRequires() || {};
  for (const name of LOCAL_CREDENTIAL_SOURCES) {
    const creds = requires[name]?.credentials;
    if (creds && creds.url) {
      const sapClient = creds.headers?.['sap-client'] || creds.client;
      return applySessionCredentials({
        url: originOf(creds.url),
        username: creds.username,
        password: creds.password,
        authentication: 'BasicAuthentication',
        ...(sapClient ? { sapClient: String(sapClient) } : {}),
      });
    }
  }

  return null;
}

/**
 * Resolves destination or throws S4HttpError if unconfigured.
 *
 * @param {object} client - S4HttpClient instance
 * @param {object} [options]
 * @returns {Promise<object>}
 */
async function requireDestination(client, options = {}) {
  const dest = await resolveDestination(client, options);
  if (!dest) {
    throw new S4HttpError('S/4HANA Destination could not be resolved or is not configured', {
      status: 502,
      code: DESTINATION_NOT_CONFIGURED,
    });
  }
  return dest;
}

module.exports = {
  resolveDestination,
  requireDestination,
};
