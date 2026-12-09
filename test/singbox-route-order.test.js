import { describe, it, expect } from 'vitest';
import { SingboxConfigBuilder } from '../src/builders/SingboxConfigBuilder.js';

/**
 * Companion to the #297 follow-up: when a user toggled clash_mode=global, DNS
 * UDP packets matched the clash_mode rule before hijack-dns and were dispatched
 * to a selector, which then failed on UDP because every node had been emitted
 * with `network: "tcp"`. The selector failure is fixed elsewhere by dropping
 * the bad field; this test pins the route ordering so even a future global-mode
 * toggle keeps DNS on the hijack path.
 */
describe('sing-box route.rules: hijack-dns precedes clash_mode rules', () => {
    const vlessUrl = 'vless://12345678-1234-1234-1234-123456789abc@example.com:443?security=tls&sni=example.com#TestVless';

    it('hijack-dns sits before any clash_mode rule', async () => {
        const builder = new SingboxConfigBuilder(vlessUrl, [], [], null, 'zh-CN', null, false);
        const result = await builder.build();
        const rules = result.route.rules;

        const dnsHijackIdx = rules.findIndex(r => r.action === 'hijack-dns' && r.protocol === 'dns');
        const firstClashModeIdx = rules.findIndex(r => r.clash_mode);

        expect(dnsHijackIdx).toBeGreaterThanOrEqual(0);
        expect(firstClashModeIdx).toBeGreaterThanOrEqual(0);
        expect(dnsHijackIdx).toBeLessThan(firstClashModeIdx);
    });

    it('sniff action is present and precedes hijack-dns', async () => {
        const builder = new SingboxConfigBuilder(vlessUrl, [], [], null, 'zh-CN', null, false);
        const result = await builder.build();
        const rules = result.route.rules;

        const sniffIdx = rules.findIndex(r => r.action === 'sniff' && !r.protocol);
        const dnsHijackIdx = rules.findIndex(r => r.action === 'hijack-dns');

        expect(sniffIdx).toBeGreaterThanOrEqual(0);
        expect(sniffIdx).toBeLessThan(dnsHijackIdx);
    });
});

describe('sing-box default DNS routing', () => {
    const proxy = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';

    it.each(['1.11', '1.12'])('routes domestic and exempt lookups before FakeIP in %s', async version => {
        const builder = new SingboxConfigBuilder(proxy, ['Youtube'], [], null, 'zh-CN', null, false, false, null, null, version);
        const { dns, inbounds, route } = await builder.build();
        const servers = Object.fromEntries(dns.servers.map(server => [server.tag, server]));

        expect(dns).toMatchObject({ final: 'dns_proxy', strategy: 'ipv4_only' });
        expect(servers.dns_proxy.detour).toBe('🚀 节点选择');
        expect(servers.dns_resolver.detour).not.toBe(servers.dns_proxy.detour);
        if (version === '1.11') {
            expect(servers.dns_proxy.address).toBe('https://dns.cloudflare.com/dns-query');
            expect(servers.dns_resolver.address).toBe('https://223.5.5.5/dns-query');
            expect(dns.rules[0]).toMatchObject({ outbound: 'any', server: 'dns_resolver' });
        } else {
            expect(servers.dns_proxy).toMatchObject({ type: 'https', server: 'dns.cloudflare.com', domain_resolver: 'dns_bootstrap' });
            expect(servers.dns_resolver).toMatchObject({ type: 'https', server: '223.5.5.5' });
            expect(route.default_domain_resolver).toBe('dns_resolver');
        }

        expect(dns.rules.slice(-3)).toEqual([
            { rule_set: ['private', 'cn'], action: 'route', server: 'dns_resolver' },
            { domain_regex: expect.any(Array), action: 'route', server: 'dns_resolver' },
            { query_type: 'A', action: 'route', server: 'dns_fakeip' }
        ]);
        const exceptions = dns.rules.find(rule => rule.domain_regex).domain_regex;
        const skipsFakeIp = domain => exceptions.some(pattern => new RegExp(pattern.replace(/^\(\?i\)/, ''), 'i').test(domain));
        for (const domain of ['router.lan', 'time.asia.apple.com', 'A.B.push.apple.com', 'push.apple.com', 'stun.a.b.c']) {
            expect(skipsFakeIp(domain)).toBe(true);
        }
        expect(skipsFakeIp('push.apple.com.example.org')).toBe(false);

        for (const tag of ['private', 'cn']) {
            expect(route.rule_set.filter(ruleSet => ruleSet.tag === tag)).toEqual([
                expect.objectContaining({ tag, url: expect.stringContaining(`/geosite/${tag}.srs`) })
            ]);
            expect(route.rules.some(rule => [].concat(rule.rule_set).includes(tag))).toBe(false);
        }
        expect(inbounds).toContainEqual({ type: 'direct', tag: 'dns-in', listen: '0.0.0.0', listen_port: 1053 });
        const listenerRule = route.rules.findIndex(rule => rule.inbound === 'dns-in' && rule.action === 'hijack-dns');
        expect(listenerRule).toBeGreaterThanOrEqual(0);
        expect(listenerRule).toBeLessThan(route.rules.findIndex(rule => rule.clash_mode));
    });
});
