'use strict';

/**
 * Lets running requests finish before the server stops (every deployment stops it). A posting must not lose its SAP
 * connection between the BAPI and its commit.
 *
 * Open connections alone do not tell what is still running: when a user closes the page, the connection is gone but
 * the posting goes on. So CAP requests are followed until their own end.
 */

const POLL_MS = 50;
const running = new Set();
const unused = new Set(); // connections that have not carried a request yet

/** Follows a CAP request until it is finished, commit or rollback included ('done'). */
function track(req) {
  const entry = {};
  running.add(entry);
  req.on('done', () => running.delete(entry));
}

/** Notes the connections without a request: Node 22 does not count them as idle, so they would hold up the stop. */
function followConnections(server) {
  server.on('connection', (socket) => {
    unused.add(socket);
    socket.once('close', () => unused.delete(socket));
  });
  server.on('request', (req) => unused.delete(req.socket));
}

/**
 * Takes no new connections and waits for the running requests.
 *
 * @param {import('node:http').Server} [server]
 * @param {number} limitMs
 * @returns {Promise<boolean>} false when the limit ended the wait
 */
async function drain(server, limitMs) {
  let open = Boolean(server && server.listening);
  if (open) server.close(() => { open = false; });
  for (const socket of unused) socket.destroy();
  const until = Date.now() + limitMs;
  while (open || running.size) {
    if (Date.now() >= until) return false;
    // A kept-alive connection (the proxy holds some) becomes idle only after its last answer.
    if (open) server.closeIdleConnections();
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

/**
 * Runs `first` before all other shutdown listeners, and the whole shutdown only once: a second signal joins the first.
 * CAP starts its listeners all at the same time. Its own roll back every open $batch and close the database
 * connections, which would end the requests that `first` waits for.
 *
 * The others get at most `limitMs`: CAP sets its forced exit only after them, and a database that does not answer could
 * hold them up without end.
 *
 * Call it once the server is listening: by then the listeners of CAP and the database are registered.
 */
function shutDownFirst(cds, first, limitMs) {
  const others = cds.listeners('shutdown').filter((fn) => fn !== first);
  let ending;
  cds.removeAllListeners('shutdown');
  cds.on('shutdown', (err) => {
    ending ??= first(err).then(() => {
      let timer;
      const limit = new Promise((resolve) => { timer = setTimeout(resolve, limitMs); });
      return Promise.race([Promise.allSettled(others.map(async (fn) => fn(err))), limit]).finally(() => clearTimeout(timer));
    });
    return ending;
  });
}

module.exports = { track, followConnections, drain, shutDownFirst };
