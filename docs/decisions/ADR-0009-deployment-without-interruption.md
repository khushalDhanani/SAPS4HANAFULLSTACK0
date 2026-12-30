# ADR-0009: Two backend places and a memory-only password store

## Status
**Accepted** (2026-12-30): the repository owner approved the plan and each change
([`egm_lite_checklist.md`](../../egm-reviews/egm_lite_checklist.md)). Tested locally with mock SAP; not yet deployed.

## Context
A deployment replaced the only backend. The app was away meanwhile, a running SAP posting could be cut, and the SAP
passwords in the backend's memory were lost, so every user was asked for the password again. The owner's rule of
2026-12-11 stays: no SAP password on a disk or in a backup, encrypted or not.

## Decision
- **Two places, one active.** `docker-compose.yml` has the backend twice. A deployment starts the new version in the free
  place, waits until it is ready, points Caddy to it and then stops the old one. A fault before that leaves the old
  version in charge.
- **A stop waits for running requests,** up to 60 s (`srv/common/requestDrain.js`).
- **PostgreSQL keeps what both places share:** sessions and failed sign-in counters, never a password.
- **`session-store` (Valkey) keeps the SAP passwords, in memory only,** encrypted with a key that the store does not get
  (`srv/auth/sessionPasswordStore.js`). It is optional: without it the app asks for the password once.
- **The server says which version runs** (`/version`). An open tab compares it with its own version and offers a reload.

## Consequences
- For about a minute two versions use one database, so an older version must work on the newer schema
  ([`postgresql.md`](../deployment/postgresql.md), "Rules for schema changes").
- A deployment needs 1500 MB of free memory; it stops without a change when there is less.
- A restart of the store or of the host asks each user for the password once.
- Whoever administers the host can read the key and the store, as they can read the backend's memory.
- The places are for deployments. Running both all the time is not tested, and one host is still not high availability.

## Rejected
- **Encrypted password in PostgreSQL:** it would reach the disk and the backups.
- **Restart in place with an update page:** users are interrupted and running postings are at risk.
- **Reload open tabs automatically:** unsaved input would be lost.
