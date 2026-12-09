/**
 * Clash Configuration
 * Base configuration template for Clash client
 */

import { DNS_BOOTSTRAP, DOMESTIC_DOH, FAKE_IP_EXEMPT_DOMAINS, FOREIGN_DOH } from './dnsDefaults.js';

export const CLASH_CONFIG = {
	'mixed-port': 7890,
	'allow-lan': true,
	'mode': 'rule',
	'log-level': 'info',
	'external-controller': ':9090',
	'sniffer': {
		'enable': true,
		'force-dns-mapping': true,
		'parse-pure-ip': true,
		'override-destination': true,
		'sniff': {
			'HTTP': { 'ports': [80, '8080-8880'] },
			'TLS': { 'ports': [443, 8443] },
			'QUIC': { 'ports': [443, 8443] }
		},
		'skip-domain': ['dlg.io.mi.com']
	},
	'rule-providers': {
		// 将由代码自动生成
	},
	'dns': {
		'enable': true,
		'ipv6': false,
		'listen': '0.0.0.0:1053',
		'enhanced-mode': 'fake-ip',
		'fake-ip-range': '198.18.0.1/15',
		'use-hosts': false,
		'respect-rules': true,
		'default-nameserver': DNS_BOOTSTRAP,
		'proxy-server-nameserver': DOMESTIC_DOH,
		'direct-nameserver': DOMESTIC_DOH,
		'nameserver': FOREIGN_DOH,
		'nameserver-policy': {
			'rule-set:cn': DOMESTIC_DOH
		},
		'fake-ip-filter': [
			'rule-set:private',
			'rule-set:cn',
			...FAKE_IP_EXEMPT_DOMAINS
		]
	},
	'proxies': [],
	'proxy-groups': []
};
