const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || ''
if (basePath && !/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]+$/.test(basePath)) {
  throw new Error(
    'NEXT_PUBLIC_BASE_PATH must be an absolute path without a trailing slash',
  )
}

const withBundleAnalyzer = require('@next/bundle-analyzer')({
  enabled: process.env.ANALYZE === 'true',
})

function publicEntries(directory, relative = '') {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name)
    const name = relative + entry.name
    if (entry.isDirectory()) return publicEntries(file, name + '/')
    if (/^(?:sw\.js|workbox-|worker-|fallback-)/.test(name)) return []
    return [
      {
        url: `${basePath}/${name}`,
        revision: crypto
          .createHash('md5')
          .update(fs.readFileSync(file))
          .digest('hex'),
      },
    ]
  })
}

const withPWA = require('next-pwa')({
  dest: 'public',
  disable: process.env.NODE_ENV === 'development',
  dynamicStartUrl: false,
  // R2 serves exact object keys. Avoid next-pwa's directory start URL.
  cacheStartUrl: false,
  additionalManifestEntries: [
    {
      url: `${basePath}/index.html`,
      revision: crypto.randomBytes(16).toString('hex'),
    },
    ...publicEntries(path.join(__dirname, 'public')),
  ],
  // Never cache AI requests, WebDAV responses, or credentials.
  runtimeCaching: [
    {
      urlPattern: ({ url, request, sameOrigin }) =>
        sameOrigin &&
        url.href.startsWith(self.registration.scope) &&
        request.mode === 'navigate',
      handler: 'NetworkFirst',
      options: { cacheName: 'flow-pages', networkTimeoutSeconds: 3 },
    },
    {
      urlPattern: ({ url, sameOrigin }) =>
        sameOrigin &&
        url.href.startsWith(self.registration.scope) &&
        /\/(?:_next\/static\/|icons\/|fonts\/)/.test(url.pathname),
      handler: 'CacheFirst',
      options: {
        cacheName: 'flow-assets',
        expiration: { maxEntries: 200, maxAgeSeconds: 365 * 24 * 60 * 60 },
      },
    },
  ],
})
const withTM = require('next-transpile-modules')([
  '@flow/internal',
  '@flow/epubjs',
  '@material/material-color-utilities',
])

/** @type {import('next').NextConfig} */
const config = {
  basePath,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  pageExtensions: ['ts', 'tsx'],
  trailingSlash: true,
  images: { unoptimized: true },
}

module.exports = withPWA(withTM(withBundleAnalyzer(config)))
