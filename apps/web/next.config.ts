import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: ['@klipmatic/shared', '@klipmatic/db', '@klipmatic/hyperframes'],
}

export default config
