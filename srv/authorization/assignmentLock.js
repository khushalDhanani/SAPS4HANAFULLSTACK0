'use strict';

/**
 * One writer of role and scope assignments at a time, across all application instances, until the caller's
 * transaction ends. The SAP sync, sign-in and administrators all read the assignments and then write what they
 * concluded, so two of them interleaving would overwrite each other's decision.
 * Take it before reading, and never start another transaction that takes it while holding it.
 */
async function lockAssignments(tx) {
  if (tx.kind === 'postgres') await tx.run("SELECT pg_advisory_xact_lock(hashtext('saps4hana.authorization.assignments'))");
}

module.exports = { lockAssignments };
