import { describe, expect, it } from 'vitest';
import { ProxyParser } from '../src/parsers/ProxyParser.js';
import { encodeBase64 } from '../src/utils.js';

const tlsLinks = [
    'vless://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee@node.example:443?security=tls',
    'trojan://password@node.example:443?security=tls',
    'hysteria2://password@node.example:443?security=tls',
    'anytls://password@node.example:443?security=tls',
    'tuic://aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee:password@node.example:443?security=tls'
];

describe('share link TLS certificate verification', () => {
    it.each(tlsLinks)('requires an explicit opt-out for %s', async (link) => {
        expect((await ProxyParser.parse(link)).tls.insecure).toBe(false);
        for (const alias of ['insecure', 'allowInsecure', 'allow_insecure', 'skip-cert-verify']) {
            for (const [value, expected] of [['0', false], ['false', false], ['invalid', false], ['1', true], ['true', true]]) {
                const proxy = await ProxyParser.parse(`${link}&${alias}=${value}`);
                expect(proxy.tls.insecure, `${alias}=${value}`).toBe(expected);
            }
        }
    });

    it.each([['0', false], ['false', false], ['1', true], [true, true]])(
        'parses VMess skip-cert-verify=%s as a boolean', async (value, expected) => {
            const link = 'vmess://' + encodeBase64(JSON.stringify({
                add: 'node.example', port: 443, tls: 'tls', 'skip-cert-verify': value
            }));
            expect((await ProxyParser.parse(link)).tls.insecure).toBe(expected);
        }
    );
});
