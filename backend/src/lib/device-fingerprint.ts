import crypto from 'crypto';

/**
 * Device fingerprint used for optional refresh-token device binding:
 * SHA-256 over the User-Agent and a client-supplied device id. The device id
 * is whatever stable identifier the client stores (e.g. a random UUID kept in
 * local storage) and is sent as `x-device-id` or `deviceId` in the body.
 */
export function computeDeviceFingerprint(userAgent: string | undefined, deviceId: string | undefined): string {
  return crypto
    .createHash('sha256')
    .update(`${(userAgent ?? '').trim()}\n${(deviceId ?? '').trim()}`)
    .digest('hex');
}
