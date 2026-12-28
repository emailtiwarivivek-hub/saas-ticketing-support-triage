import { base32 } from "@better-auth/utils/base32";
import { createOTP } from "@better-auth/utils/otp";

/** What an authenticator app shows now for the key from the setup page. */
export const code = (key: string) => createOTP(new TextDecoder().decode(base32.decode(key))).totp();
