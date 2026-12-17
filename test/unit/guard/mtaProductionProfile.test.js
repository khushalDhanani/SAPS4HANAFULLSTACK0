'use strict';

/**
 * RBAC audit F12 (2026-12-08): the deployed CAP server must run the production profile. In package.json only the
 * [production] profile authenticates with XSUAA (jwt); [development] and [test] use mocked users, and the production
 * startup guards (srv/common/productionGuard.js) only run when NODE_ENV=production. So mta.yaml sets NODE_ENV
 * explicitly instead of relying on a buildpack default, and no environment extension may override it.
 */

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../../..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const mta = read('mta.yaml');
const srvStart = mta.indexOf('- name: saps4hana-srv');
const srvModule = mta.slice(srvStart, mta.indexOf('provides:', srvStart));
const extensionsDir = path.join(root, 'mta/extensions');
const extensionFiles = fs.readdirSync(extensionsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((dir) => fs.readdirSync(path.join(extensionsDir, dir.name))
    .filter((file) => file.endsWith('.mtaext'))
    .map((file) => path.join('mta/extensions', dir.name, file)));

describe('MTA: saps4hana-srv runs the CAP production profile (audit F12)', () => {
  it('sets NODE_ENV: production in the saps4hana-srv properties', () => {
    expect(srvStart).toBeGreaterThanOrEqual(0);
    const properties = srvModule.slice(srvModule.indexOf('properties:'));
    expect(properties).toMatch(/^\s+NODE_ENV:\s*production\s*$/m);
  });

  it('package.json authenticates with XSUAA only in the production profile', () => {
    const auth = JSON.parse(read('package.json')).cds.requires.auth;
    expect(auth['[production]'].kind).toBe('jwt');
  });

  it('finds the environment extensions', () => {
    expect(extensionFiles.length).toBeGreaterThan(0);
  });

  it.each(extensionFiles)('%s does not set NODE_ENV to anything other than production', (file) => {
    const values = [...read(file).matchAll(/^\s*NODE_ENV:\s*["']?([^"'\s#]+)/gm)].map((m) => m[1]);
    values.forEach((value) => expect(value).toBe('production'));
  });
});
