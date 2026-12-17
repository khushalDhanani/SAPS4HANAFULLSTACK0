#!/usr/bin/env node
'use strict';

/**
 * A throwaway PostgreSQL server in Docker, for tests. Nothing it holds survives.
 *   node tools/postgres/throwaway.js <command> [arguments]   runs a command with the app pointed at an empty database
 */

const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');

const USER = 'saps4hana';
const settings = (database) => ({
  host: '127.0.0.1', port: Number(process.env.TEST_POSTGRES_PORT), user: USER, password: process.env.TEST_POSTGRES_PASSWORD, database
});

async function query(sql, database = 'postgres') {
  const { Client } = require('pg'); // here, because Jest loads this file once more for every test file
  const client = new Client(settings(database));
  client.on('error', () => {}); // the server ends the connection while it starts up
  await client.connect();
  try { return (await client.query(sql)).rows; } finally { await client.end(); }
}

/** Starts the server unless this process tree already has one. It stops when this process ends. */
async function startServer() {
  if (process.env.TEST_POSTGRES_PORT) return;
  const name = `saps4hana-pg-test-${process.pid}`;
  const password = crypto.randomBytes(12).toString('hex');
  try {
    execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-e', `POSTGRES_USER=${USER}`, '-e', `POSTGRES_PASSWORD=${password}`,
      '-p', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql', 'postgres:18',
      '-c', 'fsync=off', '-c', 'full_page_writes=off', '-c', 'max_connections=400'], { stdio: 'pipe' });
  } catch (err) {
    throw new Error(`The tests need Docker for their PostgreSQL database: ${String(err.stderr || err.message).trim()}`);
  }
  process.once('exit', () => execFileSync('docker', ['stop', '-t', '1', name], { stdio: 'ignore' }));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));
  process.env.TEST_POSTGRES_PORT = execFileSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8' }).trim().split('\n')[0].split(':').pop();
  process.env.TEST_POSTGRES_PASSWORD = password;
  for (let attempt = 0; ; attempt++) {
    try { await query('SELECT 1'); return; } catch (err) { if (attempt >= 120) throw err; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/** The variables that point the app at a database of this server. */
const envFor = (database) => Object.fromEntries(Object.entries(settings(database)).map(([k, v]) => [`CDS_REQUIRES_DB_CREDENTIALS_${k.toUpperCase()}`, String(v)]));

async function createDatabase(prefix = 'test', template = 'template1') {
  const name = `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
  await query(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  return name;
}
const dropDatabase = (name) => query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);

async function main([command, ...args]) {
  if (!command) throw new Error('usage: throwaway.js <command> [arguments]');
  await startServer();
  const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...envFor(await createDatabase()) } });
  process.exitCode = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', (code) => resolve(code ?? 1)); });
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { settings, query, startServer, envFor, createDatabase, dropDatabase };
