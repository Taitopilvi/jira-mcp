/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'runtime-not-to-infra',
      comment: 'The Lambda runtime (src/) must not depend on the CDK infrastructure code.',
      severity: 'error',
      from: { path: '^src/' },
      to: { path: '^infra/' },
    },
    {
      name: 'infra-not-to-runtime',
      comment: 'The CDK app deploys the bundled runtime as an asset; it must not import it.',
      severity: 'error',
      from: { path: '^infra/' },
      to: { path: '^src/' },
    },
    {
      name: 'production-not-to-test',
      severity: 'error',
      from: { path: '^(src|infra)/' },
      to: { path: '^test/' },
    },
    {
      name: 'runtime-not-to-dev-deps',
      comment: 'The Lambda bundle may only use production dependencies (and types).',
      severity: 'error',
      from: { path: '^src/' },
      to: { dependencyTypes: ['npm-dev'], dependencyTypesNot: ['type-only'] },
    },
    { name: 'not-to-unresolvable', severity: 'error', from: {}, to: { couldNotResolve: true } },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
    },
  },
};
