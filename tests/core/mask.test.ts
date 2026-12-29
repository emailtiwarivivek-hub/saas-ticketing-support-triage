import { maskSecrets, REMOVED_SECRET } from "../../src/core/mask";

test.each([
  ["my password is hunter2!", "hunter2"], ["Password: Sunshine", "Sunshine"], ["pwd=abc12345 user=bob", "abc12345"], ["login bob password Winter2026", "Winter2026"],
  ["The verification code is 482913, is that right?", "482913"], ["OTP 4829", "4829"], ["my sign-in code: 482 913", "913"], ["482913 is my verification code", "482913"],
  ["passphrase is correct-horse", "correct-horse"],
])("%s is masked", (text, secret) => {
  expect(maskSecrets(text)).toContain(REMOVED_SECRET);
  expect(maskSecrets(text)).not.toContain(secret);
  expect(maskSecrets(maskSecrets(text))).toBe(maskSecrets(text));
});
test.each([
  "My password is expired and I cannot sign in.", "The password was not accepted", "Error code 500212 when I log in", "How do I reset my password?", "Order 100245 has not arrived",
  "Call me on +49 170 1234567", "The password is wrong", "Ticket 4829 and invoice 2026-12-001", "tracking number 1234567890123456",
])("%s stays as it is", (text) => expect(maskSecrets(text)).toBe(text));

test("card numbers are masked, also with spaces", () => {
  expect(maskSecrets("Card 4242 4242 4242 4242 exp 12/28")).toBe("Card [removed: card number] exp 12/28");
  expect(maskSecrets("5555555555554444")).toBe("[removed: card number]");
});
