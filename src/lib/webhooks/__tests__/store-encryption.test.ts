/**
 * Webhook secret encryption at rest (SEC-06).
 *
 * Pins: encrypt → v1. AES-256-GCM ciphertext that decrypts back
 * to the plaintext; legacy plaintext rows pass through on read;
 * encrypting an already-ciphertext value never double-encrypts;
 * without TOKEN_ENCRYPTION_KEY the write fails closed (never a
 * plaintext fallback).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  encryptStoredWebhookSecret,
  decryptStoredWebhookSecret,
} from "../store";
import { TokenVaultError } from "@/lib/oauth/crypto";

const KEY = Buffer.alloc(32, 7).toString("base64");
const savedKey = process.env.TOKEN_ENCRYPTION_KEY;

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = KEY;
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
  else process.env.TOKEN_ENCRYPTION_KEY = savedKey;
});

describe("encryptStoredWebhookSecret / decryptStoredWebhookSecret", () => {
  it("round-trips: ciphertext is v1., decrypts back to the plaintext", () => {
    const stored = encryptStoredWebhookSecret("whsec_abc123");
    expect(stored).not.toBe("whsec_abc123");
    expect(stored.startsWith("v1.")).toBe(true);
    expect(decryptStoredWebhookSecret(stored)).toBe("whsec_abc123");
  });

  it("two encryptions of the same secret differ (random IV)", () => {
    const a = encryptStoredWebhookSecret("whsec_same");
    const b = encryptStoredWebhookSecret("whsec_same");
    expect(a).not.toBe(b);
    expect(decryptStoredWebhookSecret(a)).toBe("whsec_same");
    expect(decryptStoredWebhookSecret(b)).toBe("whsec_same");
  });

  it("legacy plaintext rows pass through on read (no v1. prefix)", () => {
    expect(decryptStoredWebhookSecret("whsec_legacy_plaintext")).toBe("whsec_legacy_plaintext");
  });

  it("encrypting an already-ciphertext value never double-encrypts", () => {
    const once = encryptStoredWebhookSecret("whsec_abc123");
    expect(encryptStoredWebhookSecret(once)).toBe(once);
    expect(decryptStoredWebhookSecret(once)).toBe("whsec_abc123");
  });

  it("empty values stay empty", () => {
    expect(encryptStoredWebhookSecret("")).toBe("");
    expect(decryptStoredWebhookSecret("")).toBe("");
  });

  it("fails closed without TOKEN_ENCRYPTION_KEY — never a plaintext fallback", () => {
    delete process.env.TOKEN_ENCRYPTION_KEY;
    expect(() => encryptStoredWebhookSecret("whsec_abc123")).toThrow(TokenVaultError);
  });

  it("tampered ciphertext throws TokenVaultError on read", () => {
    const stored = encryptStoredWebhookSecret("whsec_abc123");
    const tampered = stored.slice(0, -2) + "xx";
    expect(() => decryptStoredWebhookSecret(tampered)).toThrow(TokenVaultError);
  });
});
