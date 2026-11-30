/**
 * AES-256-GCM envelope for a manifest, with scrypt key derivation from a
 * user-supplied passphrase. The passphrase itself is never stored: it lives in
 * memory for the duration of one operation.
 *
 * Envelope layout, all base64url so the payload survives any WebDAV folder:
 *   DSHNS1.<salt:16>.<iv:12>.<authTag:16>.<ciphertext>
 */

import { createCipheriv, createDecipheriv, randomBytes, scrypt as scryptCallback } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)

/** Envelope prefix; bumping it makes an old payload readable-only instead of misparsed. */
const PREFIX = 'DSHNS1'
const SALT_BYTES = 16
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32
/** Deliberately above N=2^14 so a stolen manifest costs real work to attack. */
const SCRYPT_OPTIONS = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 }

/**
 * Encrypt one JSON-serializable value.
 * @param value - manifest to protect.
 * @param passphrase - non-empty user passphrase.
 * @returns A single envelope string.
 */
export async function seal(value, passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw new Error('A passphrase is required to encrypt the manifest')
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const key = await scrypt(passphrase.normalize('NFKC'), salt, KEY_BYTES, SCRYPT_OPTIONS)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return [PREFIX, salt.toString('base64url'), iv.toString('base64url'), tag.toString('base64url'), ciphertext.toString('base64url')].join('.')
}

/**
 * Decrypt one envelope string.
 * @param envelope - value produced by {@link seal}.
 * @param passphrase - the same passphrase used to seal it.
 * @returns The original value.
 */
export async function open(envelope, passphrase) {
  const parts = String(envelope).trim().split('.')
  if (parts.length !== 5 || parts[0] !== PREFIX) throw new Error('The remote manifest is not a DSH sync envelope')
  if (typeof passphrase !== 'string' || passphrase.length === 0) throw new Error('This manifest is encrypted; a passphrase is required')
  const salt = Buffer.from(parts[1], 'base64url')
  const iv = Buffer.from(parts[2], 'base64url')
  const tag = Buffer.from(parts[3], 'base64url')
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('The remote manifest envelope is malformed')
  const key = await scrypt(passphrase.normalize('NFKC'), salt, KEY_BYTES, SCRYPT_OPTIONS)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  let plaintext
  try {
    plaintext = Buffer.concat([decipher.update(Buffer.from(parts[4], 'base64url')), decipher.final()])
  } catch {
    throw new Error('Wrong passphrase, or the remote manifest was modified')
  }
  return JSON.parse(plaintext.toString('utf8'))
}

/**
 * Whether a stored payload is an encrypted envelope rather than plain JSON.
 * @param text - raw remote body.
 * @returns True for an envelope.
 */
export function isEnvelope(text) {
  return typeof text === 'string' && text.trimStart().startsWith(`${PREFIX}.`)
}
