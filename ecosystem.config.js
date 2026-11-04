// Optional local static preview under PM2. Object storage needs no Node process.
module.exports = {
  apps: [
    {
      name: 'flow-reader',
      script: 'scripts/serve-static.mjs',
      args: 'apps/reader/out 7127',
      cwd: __dirname,
    },
    {
      name: 'flow-website',
      script: 'scripts/serve-static.mjs',
      args: 'apps/website/out 7117',
      cwd: __dirname,
    },
  ],
}
