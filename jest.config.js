/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/tests'],
  testMatch: ['**/*.test.ts', '**/*.spec.ts'],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '/node_modules/(parse5|entities)/.+\\.js$': '<rootDir>/tests/esbuild-transformer.cjs',
  },
  transformIgnorePatterns: ['/node_modules/(?!parse5/|entities/)'],
  collectCoverageFrom: [
    'livetemplate-client.ts',
    'compiler/**/*.ts',
    'dom/**/*.ts',
    'state/**/*.ts',
    'transport/**/*.ts',
    'upload/**/*.ts',
    'utils/**/*.ts',
    '!**/index.ts',
    '!**/types.ts',
    '!tests/**',
    '!dist/**'
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  verbose: true
};