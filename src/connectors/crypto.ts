import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "../env";

// AES-256-GCM, stored as nonce + tag + text. The organisation is part of the check,
// so a value copied to another organisation's row cannot be read there.

export function encrypt(orgId: string, plain: string): { value: string; keyVersion: number } {
  const keyVersion = env.CREDENTIALS_KEYS.length;
  if (!keyVersion) throw new Error("CREDENTIALS_KEYS is not set");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", env.CREDENTIALS_KEYS[keyVersion - 1], nonce).setAAD(Buffer.from(orgId));
  const text = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return { value: Buffer.concat([nonce, cipher.getAuthTag(), text]).toString("base64"), keyVersion };
}

export function decrypt(orgId: string, value: string, keyVersion: number): string {
  const key = env.CREDENTIALS_KEYS[keyVersion - 1];
  if (!key) throw new Error(`CREDENTIALS_KEYS has no key ${keyVersion}`);
  const data = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(orgId)).setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
}
