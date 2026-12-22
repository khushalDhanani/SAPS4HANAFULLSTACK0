module.exports = {
  testEnvironment: 'node',
  testTimeout: 60000,
  verbose: true,
  testMatch: [
    '**/test/unit/**/*.test.js',
    '**/test/integration/**/*.test.js',
    '**/test/performance/**/*.test.js',
    '**/test/a11y/**/*.test.js',
    '**/test/smoke/**/*.test.js',
    '**/test/postgres/**/*.test.js'
  ],
  // One PostgreSQL server in Docker for the run, one database per test file.
  globalSetup: '<rootDir>/test/support/database.js',
  // With --shard: shards of about equal duration.
  testSequencer: '<rootDir>/tools/ci/jest-sequencer.js',
  setupFiles: ['<rootDir>/test/setupEnv.js'],
  setupFilesAfterEnv: ['<rootDir>/test/support/databasePerFile.js'],
  moduleNameMapper: {
    '^node-rfc$': '<rootDir>/test/mocks/node-rfc.js'
  },
  // All first-party server code. srv/external holds only generated service models (.cds/.csn/.edmx).
  collectCoverageFrom: [
    'server.js',
    'srv/**/*.js',
    '!srv/external/**',
    '!**/node_modules/**'
  ],
  coverageReporters: ['text', 'lcov', 'json-summary', 'clover'],
  // Floors sit about two points under the values measured on 2026-11-23, so a real drop
  // fails CI and normal churn does not. Raise them when coverage rises; never lower one to make a build pass.
  // A directory key is checked on the files under it taken together, and those files leave `global`.
  coverageThreshold: {
    // Everything not named below. Measured: statements 89.03, branches 80.30, functions 85.71, lines 90.51.
    global: {
      statements: 87,
      branches: 78,
      functions: 83,
      lines: 88
    },
    // S/4HANA adapters and clients. Measured: statements 92.28, branches 77.07, functions 97.96, lines 93.36.
    './srv/integration/s4hana/': {
      statements: 90,
      branches: 75,
      functions: 96,
      lines: 91
    },
    // srv/auth/ only. The trailing slash matters: Jest matches a key as a plain path prefix, and the former key
    // './srv/auth' also took in srv/authorization/ and srv/auth-service.js (the authorization code added 2026-12-05..08
    // then failed this gate). srv/auth-service.js counts under `global`.
    // Measured (2026-11-23, with srv/auth-service.js): statements 89.38, branches 83.58, functions 88.88, lines 92.02.
    // Measured 2026-12-09 (srv/auth/ only): statements 91.13, branches 82.68, functions 93.26, lines 94.03.
    './srv/auth/': {
      statements: 87,
      branches: 81,
      functions: 85,
      lines: 90
    },
    // Path prefix: srv/authorization/ and srv/authorization-service.js (role sync, Roles & Rights service).
    // Measured 2026-12-09: statements 89.66, branches 73.43, functions 92.42, lines 92.28.
    './srv/authorization': {
      statements: 87,
      branches: 71,
      functions: 90,
      lines: 90
    },
    './srv/common/productionGuard.js': {
      branches: 70,
      functions: 100,
      lines: 90,
      statements: 80
    }
  }
};
