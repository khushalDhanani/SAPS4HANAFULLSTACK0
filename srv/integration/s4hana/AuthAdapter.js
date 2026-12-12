const cds = require('@sap/cds');
const LOG = require('../../common/logger')('auth');
const { S4HttpClient } = require('./S4HttpClient');
const s4Config = require('./s4Config');
const loginPerfDiagnostics = require('../../common/loginPerfDiagnostics');

/**
 * Adapter class to encapsulate authentication and credential validation
 * against SAP S/4HANA Gateway catalog service using the shared S4HttpClient.
 *
 * Keeps technical S/4 communication strictly within srv/integration/s4hana/
 * per architectural boundaries.
 */
class AuthAdapter {
  constructor(options = {}) {
    this.client = options.client || new S4HttpClient();
    this.destinationName = this.client.destinationName;
  }

  /**
   * Resolves destination for S/4HANA communication using the shared S4HttpClient.
   *
   * @param {Object} [options]
   * @returns {Promise<Object|null>}
   */
  async _getDestination(options = {}) {
    return this.client.resolveDestination(options);
  }

  /**
   * Resolves the S/4HANA base URL.
   *
   * @param {Object} [options]
   * @returns {Promise<string|null>} Base URL (e.g., "https://s4hana.example.corp:44300")
   */
  async resolveBaseUrl(options = {}) {
    if (options.baseUrl) return options.baseUrl.replace(/\/+$/, '');
    const dest = await this._getDestination(options);
    return dest && dest.url ? dest.url.replace(/\/+$/, '') : null;
  }

  /**
   * Adapter helper to support legacy fetch mock functions in tests.
   *
   * @private
   */
  _adaptFetch(fetchFn) {
    return async (destination, requestConfig) => {
      const fullUrl = destination.url + requestConfig.url;
      const sAuthHeader = 'Basic ' + Buffer.from(`${destination.username}:${destination.password}`).toString('base64');
      const resp = await fetchFn(fullUrl, {
        method: (requestConfig.method || 'GET').toUpperCase(),
        headers: {
          Authorization: sAuthHeader,
          Accept: 'application/json',
          ...(requestConfig.headers || {})
        }
      });
      if (!resp.ok) {
        const error = new Error(`Request failed with status code ${resp.status}`);
        error.response = { status: resp.status, data: resp.data };
        throw error;
      }
      return { status: resp.status, data: resp.data };
    };
  }

  /**
   * Validates user credentials against S/4HANA Gateway Catalog Service.
   * Performs a safe read-only catalog query via SAP Cloud SDK HTTP client.
   *
   * @param {string} username - S/4 user ID / logon name
   * @param {string} password - S/4 user password
   * @param {Object} [options] - Optional overrides for testing/configuration
   * @param {string} [options.baseUrl] - Direct S/4 base URL override
   * @param {string} [options.client] - SAP client override
   * @param {Object} [options.destination] - Destination object override
   * @param {Function} [options.executeHttpRequest] - Custom HTTP execution function
   * @param {Function} [options.fetchFn] - Legacy fetch function mock for backward test compatibility
   * @returns {Promise<{ authenticated: boolean, statusCode: number, message: string, system?: string, client?: string }>}
   */
  async validateCredentials(username, password, options = {}) {
    if (!username || !username.trim()) {
      return {
        authenticated: false,
        statusCode: 400,
        message: 'Username is required.'
      };
    }
    if (!password || !password.trim()) {
      return {
        authenticated: false,
        statusCode: 400,
        message: 'Password is required.'
      };
    }

    const sUser = username.trim();
    // Sent exactly as typed (never trimmed): SAP decides whether spaces belong to the password.
    const sPass = String(password);
    const sClient = options.client || (process.env.S4_CLIENT && process.env.S4_CLIENT.trim()) || s4Config.getClient();

    const lookupOpts = { ...options, username: sUser, password: sPass, sapClient: sClient };
    const baseDest = options.destination || (await loginPerfDiagnostics.measure('sap.http.destination_lookup', () => this._getDestination(lookupOpts)));
    // Reuse the resolved destination: resolveBaseUrl() would call _getDestination() a second time here.
    const baseUrl = options.baseUrl || (baseDest && baseDest.url) || null;

    if (!baseUrl) {
      LOG.error('S/4HANA destination URL is not configured.');
      return {
        authenticated: false,
        statusCode: 500,
        message: 'S/4HANA system is not configured. Contact your administrator.'
      };
    }

    // Build target destination with caller credentials managed by SAP Cloud SDK
    const targetDestination = {
      ...(baseDest || {}),
      url: baseUrl.replace(/\/+$/, ''),
      username: sUser,
      password: sPass,
      authentication: 'BasicAuthentication'
    };

    const executeFn = options.executeHttpRequest || (options.fetchFn ? this._adaptFetch(options.fetchFn) : this.client._execute);

    try {
      const response = await loginPerfDiagnostics.measure('sap.http.gateway_credential_check', () => executeFn(targetDestination, {
        method: 'get',
        url: `/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection?$top=1&sap-client=${sClient}`,
        headers: {
          'Accept': 'application/json'
        }
      }, { fetchCsrfToken: false }));

      const status = response.status || 200;
      if (status >= 200 && status < 300) {
        return {
          authenticated: true,
          statusCode: status,
          message: 'Authentication successful.',
          system: s4Config.getSystemLabel(sClient, options.systemName),
          client: sClient
        };
      }
    } catch (err) {
      const status = err.response?.status;
      // Server-side log only (the user sees the messages below): the HTTP status tells a wrong password (401) from
      // a refused catalog read (403) and from a connection problem. It names the user, never the password.
      const sWho = sUser.toLowerCase();
      const rawMsg = String(
        err.response?.headers?.['sap-message'] ||
        err.response?.data?.error?.message?.value ||
        err.response?.data?.error?.message ||
        err.response?.data ||
        ''
      );
      if (status === 401) {
        if (/lock|sperr/i.test(rawMsg)) {
          LOG.warn(`S/4HANA sign-in check for '${sWho}': HTTP 401 (user locked)`);
          return {
            authenticated: false,
            statusCode: status,
            message: 'Your SAP user account is locked. Contact your SAP administrator (SU01).'
          };
        }
        if (/expir|kennwort|password.*chang/i.test(rawMsg)) {
          LOG.warn(`S/4HANA sign-in check for '${sWho}': HTTP 401 (password expired)`);
          return {
            authenticated: false,
            statusCode: status,
            message: 'Your SAP password has expired or must be changed in SAP GUI before signing in.'
          };
        }
        LOG.warn(`S/4HANA sign-in check for '${sWho}': HTTP 401 (SAP did not accept the user name and password)`);
        return {
          authenticated: false,
          statusCode: status,
          message: 'Invalid username or password. S/4HANA logon failed (check credentials or SU01 lock status).'
        };
      }
      if (status === 403) {
        // SAP answers 401 for a wrong password, a locked user or an expired password. A 403 comes after SAP has
        // logged the user on: the password is right, only the read of the Gateway catalog is not authorized (no
        // Fiori/Gateway role). The catalog is not what the app needs, so the sign-in is accepted; every later SAP
        // call still runs with the user's own credentials and SAP checks it.
        LOG.warn(`S/4HANA sign-in check for '${sWho}': HTTP 403 (password accepted; SAP refused the read of the Gateway service catalog /IWFND/CATALOGSERVICE, sign-in continues)`);
        return {
          authenticated: true,
          statusCode: status,
          message: 'Authentication successful.',
          catalogAuthorized: false,
          system: s4Config.getSystemLabel(sClient, options.systemName),
          client: sClient
        };
      }

      if (!err.response) {
        LOG.error(`S/4HANA connection error during the sign-in check for '${sWho}' (no HTTP answer${err.code ? `, ${err.code}` : ''}):`, err.message);
        if (/certificate|altnames|ERR_TLS|SELF_SIGNED/i.test(`${err.code || ''} ${err.message || ''}`)) {
          return {
            authenticated: false,
            statusCode: 503,
            message: "SAP S/4HANA's security certificate was rejected. S4_DESTINATION_URL must use the host name on the certificate, not an IP address, and the server must be started with that certificate trusted (npm start)."
          };
        }
        return {
          authenticated: false,
          statusCode: 503,
          message: 'Cannot connect to S/4HANA system. Please check network connectivity and try again.'
        };
      }

      LOG.error(`S/4HANA sign-in check for '${sWho}': unexpected HTTP ${status}`);
      return {
        authenticated: false,
        statusCode: status,
        message: `S/4HANA system returned an unexpected response (HTTP ${status}). Please try again.`
      };
    }
  }
}

const defaultAuthAdapter = new AuthAdapter();
defaultAuthAdapter.AuthAdapter = AuthAdapter;

module.exports = defaultAuthAdapter;
