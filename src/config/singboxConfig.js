/**
 * Sing-box Configuration
 * Base configuration template for Sing-box client
 */

import { DNS_BOOTSTRAP, DOMESTIC_DOH, FAKE_IP_EXEMPT_DOMAINS, FOREIGN_DOH } from './dnsDefaults.js';

const directDoh = new URL(DOMESTIC_DOH[0]);
const proxyDoh = new URL(FOREIGN_DOH[0]);
const fakeIpRange = "198.18.0.0/15";
const dnsInbound = { type: 'direct', tag: 'dns-in', listen: '0.0.0.0', listen_port: 1053 };

// Keep a wildcard to one label and let +. include the base domain and all subdomains.
const fakeIpExemptRegex = FAKE_IP_EXEMPT_DOMAINS.map(pattern => {
	const labels = pattern.split(".");
	const optionalSubdomains = labels[0] === "+" ? "(?:[^.]+\\.)*" : "";
	if (optionalSubdomains) labels.shift();
	const domain = labels.map(label => label === "*" ? "[^.]+" : label).join("\\.");
	return `(?i)^${optionalSubdomains}${domain}$`;
});

// These real-address lookups must take precedence over the general FakeIP rule.
const dnsRules = [
	{ clash_mode: "direct", action: "route", server: "dns_resolver" },
	{ rule_set: ["private", "cn"], action: "route", server: "dns_resolver" },
	{ domain_regex: fakeIpExemptRegex, action: "route", server: "dns_resolver" },
	{ query_type: "A", action: "route", server: "dns_fakeip" }
];

export const SING_BOX_CONFIG = {
	dns: {
		servers: [
			{
				type: "https",
				tag: "dns_proxy",
				server: proxyDoh.hostname,
				path: proxyDoh.pathname,
				domain_resolver: "dns_bootstrap"
			},
			{ type: "https", tag: "dns_resolver", server: directDoh.hostname, path: directDoh.pathname },
			{ type: "udp", tag: "dns_bootstrap", server: DNS_BOOTSTRAP[0] },
			{ type: "fakeip", tag: "dns_fakeip", inet4_range: fakeIpRange }
		],
		rules: dnsRules,
		final: "dns_proxy",
		strategy: "ipv4_only"
	},
	ntp: {
		enabled: true,
		server: 'time.apple.com',
		server_port: 123,
		interval: '30m'
	},
	inbounds: [
		dnsInbound,
		{ type: 'mixed', tag: 'mixed-in', listen: '0.0.0.0', listen_port: 2080 },
		{ type: 'tun', tag: 'tun-in', address: '172.19.0.1/30', auto_route: true, strict_route: true, stack: 'mixed' }
	],
	outbounds: [
		{ type: "direct", tag: 'DIRECT' }
	],
	route: {
		default_domain_resolver: "dns_resolver",
		"rule_set": [
			{
				"tag": "geosite-geolocation-!cn",
				"type": "local",
				"format": "binary",
				"path": "geosite-geolocation-!cn.srs"
			}
		],
		rules: []
	},
	experimental: {
		cache_file: {
			enabled: true,
			store_fakeip: true
		}
	}
};

export const SING_BOX_CONFIG_V1_11 = {
	dns: {
		servers: [
			{ tag: "dns_proxy", address: FOREIGN_DOH[0], address_resolver: "dns_bootstrap" },
			{ tag: "dns_resolver", address: DOMESTIC_DOH[0], detour: "DIRECT" },
			{ tag: "dns_bootstrap", address: DNS_BOOTSTRAP[0], detour: "DIRECT" },
			{ tag: "dns_fakeip", address: "fakeip" }
		],
		rules: [
			{ outbound: "any", action: "route", server: "dns_resolver" },
			...dnsRules
		],
		final: "dns_proxy",
		strategy: "ipv4_only",
		independent_cache: true,
		fakeip: { enabled: true, inet4_range: fakeIpRange }
	},
	ntp: {
		enabled: true,
		server: 'time.apple.com',
		server_port: 123,
		interval: '30m'
	},
	inbounds: [
		dnsInbound,
		{ type: 'mixed', tag: 'mixed-in', listen: '0.0.0.0', listen_port: 2080 },
		{ type: 'tun', tag: 'tun-in', address: '172.19.0.1/30', auto_route: true, strict_route: true, stack: 'mixed' }
	],
	outbounds: [
		{ type: "direct", tag: 'DIRECT' }
	],
	route: {
		"rule_set": [],
		rules: []
	},
	experimental: {
		cache_file: {
			enabled: true,
			store_fakeip: true
		}
	}
};
