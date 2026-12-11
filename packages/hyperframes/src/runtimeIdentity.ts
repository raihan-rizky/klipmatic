import { createHash } from 'node:crypto'
import fonts from '../assets/fonts.json'

export const RUNTIME_VERSION = '0.10.35'
export const RUNTIME_ID = `${RUNTIME_VERSION}:adapter-1:gsap-3.14.2:fonts-${createHash('sha256').update(JSON.stringify(fonts.map(({ path, sha256 }) => ({ path, sha256 })))).digest('hex')}`
