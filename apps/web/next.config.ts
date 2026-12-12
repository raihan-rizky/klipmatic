import type { NextConfig } from 'next'
import path from 'node:path'

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: path.join(__dirname, '../..'),
  transpilePackages: ['@klipmatic/shared', '@klipmatic/db', '@klipmatic/hyperframes'],
}

export default config
