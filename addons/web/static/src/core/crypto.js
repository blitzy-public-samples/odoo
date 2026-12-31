export const CRYPTO_ALGO = "AES-GCM";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

function importAesKey(secret, usages) {
    return window.crypto.subtle.importKey(
        "raw",
        new Uint8Array(secret.match(/../g).map((h) => parseInt(h, 16))).buffer,
        CRYPTO_ALGO,
        false,
        usages
    );
}

export function importReadKey(secret) {
    return importAesKey(secret, ["encrypt", "decrypt"]);
}

export async function wrapQueueKey(key, wrapSecret) {
    const wrappingKey = await importAesKey(wrapSecret, ["wrapKey"]);
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await window.crypto.subtle.wrapKey("raw", key, wrappingKey, {
        name: CRYPTO_ALGO,
        iv,
    });
    return { wrappedKey, iv };
}

export async function unwrapQueueKey({ wrappedKey, iv }, wrapSecret) {
    const wrappingKey = await importAesKey(wrapSecret, ["unwrapKey"]);
    return window.crypto.subtle.unwrapKey(
        "raw",
        wrappedKey,
        wrappingKey,
        { name: CRYPTO_ALGO, iv },
        CRYPTO_ALGO,
        false,
        ["encrypt", "decrypt"]
    );
}

export class Crypto {
    constructor(secret) {
        this._cryptoKey = null;
        const keyReady =
            typeof CryptoKey !== "undefined" && secret instanceof CryptoKey
                ? Promise.resolve(secret)
                : importReadKey(secret);
        this._ready = keyReady
            .then((encryptedKey) => {
                this._cryptoKey = encryptedKey;
            });
    }

    async encrypt(value) {
        await this._ready;
        // The iv must never be reused with a given key.
        const iv = window.crypto.getRandomValues(new Uint8Array(12));
        const ciphertext = await window.crypto.subtle.encrypt(
            {
                name: CRYPTO_ALGO,
                iv,
                length: 64, // length of the counter in bits
            },
            this._cryptoKey,
            encoder.encode(JSON.stringify(value)) // encoded Data
        );
        return { ciphertext, iv };
    }

    async decrypt({ ciphertext, iv }) {
        await this._ready;
        const decrypted = await window.crypto.subtle.decrypt(
            {
                name: CRYPTO_ALGO,
                iv,
                length: 64,
            },
            this._cryptoKey,
            ciphertext
        );
        return JSON.parse(decoder.decode(decrypted));
    }
}
