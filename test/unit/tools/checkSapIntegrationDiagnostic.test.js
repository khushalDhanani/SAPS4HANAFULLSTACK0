'use strict';

/**
 * test/unit/tools/checkSapIntegrationDiagnostic.test.js
 *
 * Unit tests for tools/check-sap-integration-diagnostic.js bootstrap and CA resolution.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveBootstrapEnv } = require('../../../tools/check-sap-integration-diagnostic');

describe('check-sap-integration-diagnostic bootstrapping', () => {
  const rootDir = path.resolve(__dirname, '../../..');

  it('detects existing certs/ca-bundle.pem and sets NODE_EXTRA_CA_CERTS in an isolated mock root', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'root-ca-test-'));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'home-ca-test-'));
    const certsDir = path.join(tmpRoot, 'certs');
    fs.mkdirSync(certsDir, { recursive: true });
    const caFile = path.join(certsDir, 'ca-bundle.pem');
    fs.writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----');

    try {
      const { env, needsRespawn } = resolveBootstrapEnv({}, { rootDir: tmpRoot, homedir: tmpHome, systemSdkDirs: [] });
      expect(needsRespawn).toBe(true);
      expect(env.NODE_EXTRA_CA_CERTS).toBe(caFile);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('detects existing ~/.sap-certs/s4-dev.pem when present in user homedir', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'root-test-'));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'home-test-'));
    const sapCertsDir = path.join(tmpHome, '.sap-certs');
    fs.mkdirSync(sapCertsDir, { recursive: true });
    const homeCert = path.join(sapCertsDir, 's4-dev.pem');
    fs.writeFileSync(homeCert, '-----BEGIN CERTIFICATE-----\nhome\n-----END CERTIFICATE-----');

    try {
      const { env, needsRespawn } = resolveBootstrapEnv({}, { rootDir: tmpRoot, homedir: tmpHome, systemSdkDirs: [] });
      expect(needsRespawn).toBe(true);
      expect(env.NODE_EXTRA_CA_CERTS).toBe(homeCert);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('preserves existing NODE_EXTRA_CA_CERTS and does not set needsRespawn when no other changes needed', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-root-'));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-home-'));
    const customCa = '/custom/path/ca.pem';

    try {
      const { env, needsRespawn } = resolveBootstrapEnv(
        { NODE_EXTRA_CA_CERTS: customCa },
        { rootDir: tmpRoot, homedir: tmpHome, systemSdkDirs: [] }
      );
      expect(env.NODE_EXTRA_CA_CERTS).toBe(customCa);
      expect(needsRespawn).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('configures DYLD_LIBRARY_PATH or LD_LIBRARY_PATH when NW RFC SDK library is present', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rfc-root-'));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rfc-home-'));
    const sdkLibDir = path.join(tmpRoot, 'nwrfcsdk', 'lib');
    fs.mkdirSync(sdkLibDir, { recursive: true });

    const libFile = process.platform === 'darwin' ? 'libsapnwrfc.dylib' : 'libsapnwrfc.so';
    const envKey = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
    fs.writeFileSync(path.join(sdkLibDir, libFile), '');

    try {
      const { env, needsRespawn } = resolveBootstrapEnv(
        { NODE_EXTRA_CA_CERTS: '/dummy/ca.pem' },
        { rootDir: tmpRoot, homedir: tmpHome, systemSdkDirs: [] }
      );

      expect(needsRespawn).toBe(true);
      expect(env[envKey].split(path.delimiter)[0]).toBe(sdkLibDir);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('falls back to a machine-wide NW RFC SDK folder (systemSdkDirs) when the project and home have none', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-root-'));
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-home-'));
    const tmpSystem = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-sdk-'));
    const libFile = process.platform === 'darwin' ? 'libsapnwrfc.dylib' : 'libsapnwrfc.so';
    const envKey = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH';
    fs.writeFileSync(path.join(tmpSystem, libFile), '');

    try {
      const { env, needsRespawn } = resolveBootstrapEnv(
        { NODE_EXTRA_CA_CERTS: '/dummy/ca.pem' },
        { rootDir: tmpRoot, homedir: tmpHome, systemSdkDirs: [tmpSystem] }
      );
      expect(needsRespawn).toBe(true);
      expect(env[envKey].split(path.delimiter)[0]).toBe(tmpSystem);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      fs.rmSync(tmpHome, { recursive: true, force: true });
      fs.rmSync(tmpSystem, { recursive: true, force: true });
    }
  });

  // The CA bundle is local configuration (certs/* is gitignored), so a CI checkout has none; the isolated-root
  // tests above cover the lookup itself. This one runs only where a bundle is actually present.
  const localCa = [path.join(os.homedir(), '.sap-certs/s4-dev.pem'), path.join(rootDir, 'certs/ca-bundle.pem')].some((f) => fs.existsSync(f));
  (localCa ? it : it.skip)('returns a verified valid CA certificate file in actual workspace', () => {
    const { env } = resolveBootstrapEnv({}, { rootDir });
    expect(env.NODE_EXTRA_CA_CERTS).toBeDefined();
    expect(fs.existsSync(env.NODE_EXTRA_CA_CERTS)).toBe(true);
  });
});
