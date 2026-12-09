/**
 * Rule Generators
 * Functions for generating rules and rule sets
 */

import { UNIFIED_RULES, RULE_OPTIONS, PREDEFINED_RULE_SETS, SITE_RULE_SETS, IP_RULE_SETS, CLASH_SITE_RULE_SETS } from './rules.js';
import { SITE_RULE_SET_BASE_URL, IP_RULE_SET_BASE_URL, CLASH_SITE_RULE_SET_BASE_URL, CLASH_IP_RULE_SET_BASE_URL } from './ruleUrls.js';

function toStringArray(value) {
	if (Array.isArray(value)) {
		return value
			.filter(x => typeof x === 'string').map(x => x.trim())
			.filter(Boolean);
	}
	if (typeof value === 'string') {
		return value.split(',').map(x => x.trim()).filter(Boolean);
	}
	return [];
}

// Rule identifiers become part of remote rule-set URLs, so reject path and URL control characters.
// Geosite names also use ! for exclusions and @ for attributes.
const SAFE_RULE_ID_RE = /^[A-Za-z0-9_!@-]+(?:\.[A-Za-z0-9_!@-]+)*$/;

function sanitizeRuleIds(values) {
	return toStringArray(values).filter(value => SAFE_RULE_ID_RE.test(value));
}

function resolveSelectedRuleDefinitions(selectedRules, ruleDefinitions = UNIFIED_RULES) {
	if (typeof selectedRules === 'string' && Object.hasOwn(PREDEFINED_RULE_SETS, selectedRules)) {
		selectedRules = PREDEFINED_RULE_SETS[selectedRules];
	}
	if (!Array.isArray(selectedRules) || selectedRules.length === 0) {
		selectedRules = PREDEFINED_RULE_SETS.minimal;
	}
	const selected = new Set(selectedRules);
	return ruleDefinitions.flatMap(rule => {
		// A category selection takes precedence over stale or conflicting child selections.
		if (selected.has(rule.name)) return [rule];
		return (RULE_OPTIONS[rule.name] || []).filter(option => selected.has(option.name));
	});
}

// First-match routing needs service-specific domains before broad vendor and region sets.
const CLASH_DOMAIN_ORDER = new Map([
	'Private', 'Ad Block',
	'AI Services', 'Bilibili', 'Youtube', 'Google', 'Telegram', 'Github',
	'Social Media', 'Streaming', 'Gaming', 'Education', 'Financial', 'Cryptocurrency',
	'Cloud Services', 'Microsoft', 'Apple', 'Location:CN', 'Non-China'
].map((name, index) => [name, index]));

const CLASH_RULE_DEFINITIONS = [...UNIFIED_RULES].sort((a, b) => {
	const order = rule => CLASH_DOMAIN_ORDER.get(rule.name) ?? CLASH_DOMAIN_ORDER.size;
	return order(a) - order(b);
});

const CLASH_CHINA_EXCEPTIONS = new Map([
	['steam', 'steam-cn'],
	['microsoft', 'microsoft-cn'],
	['apple', 'apple-cn']
]);
const CLASH_SITE_SOURCES = new Map([
	['steam-cn', 'steam@cn'],
	['microsoft-cn', 'microsoft@cn'],
	['apple-cn', 'apple-cn']
]);

function resolveClashRuleDefinitions(selectedRules) {
	return resolveSelectedRuleDefinitions(selectedRules, CLASH_RULE_DEFINITIONS)
		.flatMap(rule => {
			const siteRules = rule.clash_site_rules ?? rule.site_rules;
			const chinaExceptions = siteRules.map(site => CLASH_CHINA_EXCEPTIONS.get(site)).filter(Boolean);
			const clashRule = { ...rule, site_rules: siteRules };
			if (chinaExceptions.length === 0) return [clashRule];

			return [{ name: 'Location:CN', site_rules: chinaExceptions, ip_rules: [] }, clashRule];
		});
}

// Helper function to get outbounds based on selected rule names
export function getOutbounds(selectedRuleNames) {
	if (!Array.isArray(selectedRuleNames) || selectedRuleNames.length === 0) {
		return [];
	}
	return resolveSelectedRuleDefinitions(selectedRuleNames).map(rule => rule.name);
}

// Helper function to generate rules based on selected rule names
export function generateRules(selectedRules = [], customRules = [], { clash = false } = {}) {
	const resolveDefinitions = clash ? resolveClashRuleDefinitions : resolveSelectedRuleDefinitions;
	const rules = resolveDefinitions(selectedRules).map(rule => ({
		site_rules: rule.site_rules,
		ip_rules: rule.ip_rules,
		domain_suffix: rule?.domain_suffix,
		ip_cidr: rule?.ip_cidr,
		outbound: rule.name
	}));

	// Builders reuse this array, so generating rules must not change their priority order.
	customRules.slice().reverse().forEach((rule) => {
		rules.unshift({
			site_rules: sanitizeRuleIds(rule.site),
			ip_rules: sanitizeRuleIds(rule.ip),
			domain_suffix: toStringArray(rule.domain_suffix),
			domain_keyword: toStringArray(rule.domain_keyword),
			ip_cidr: toStringArray(rule.ip_cidr),
			src_ip_cidr: toStringArray(rule.src_ip_cidr),
			protocol: toStringArray(rule.protocol),
			outbound: rule.name,
			...(clash && { custom: true })
		});
	});

	return rules;
}

export function generateRuleSets(selectedRules = [], customRules = [], { dnsSiteRules = [] } = {}) {
	const ruleDefinitions = resolveSelectedRuleDefinitions(selectedRules);

	const siteRuleSets = new Set();
	const ipRuleSets = new Set();

	const ruleSets = [];

	ruleDefinitions.forEach(rule => {
		rule.site_rules.forEach(siteRule => siteRuleSets.add(siteRule));
		rule.ip_rules.forEach(ipRule => ipRuleSets.add(ipRule));
	});

	const site_rule_sets = Array.from(siteRuleSets).map(rule => ({
		tag: rule,
		type: 'remote',
		format: 'binary',
		url: `${SITE_RULE_SET_BASE_URL}${SITE_RULE_SETS[rule]}`,
	}));

	const ip_rule_sets = Array.from(ipRuleSets).map(rule => ({
		tag: `${rule}-ip`,
		type: 'remote',
		format: 'binary',
		url: `${IP_RULE_SET_BASE_URL}${IP_RULE_SETS[rule]}`,
	}));

	if (!ruleDefinitions.some(rule => rule.name === 'Non-China')) {
		site_rule_sets.push({
			tag: 'geolocation-!cn',
			type: 'remote',
			format: 'binary',
			url: `${SITE_RULE_SET_BASE_URL}geolocation-!cn.srs`,
		});
	}

	if (customRules) {
		customRules.forEach(rule => {
			sanitizeRuleIds(rule.site).forEach(site => {
				site_rule_sets.push({
					tag: site,
					type: 'remote',
					format: 'binary',
					url: `${SITE_RULE_SET_BASE_URL}${site}.srs`,
				});
			});
			sanitizeRuleIds(rule.ip).forEach(ip => {
				ip_rule_sets.push({
					tag: `${ip}-ip`,
					type: 'remote',
					format: 'binary',
					url: `${IP_RULE_SET_BASE_URL}${ip}.srs`,
				});
			});
		});
	}

	const existingSiteTags = new Set(site_rule_sets.map(ruleSet => ruleSet.tag));
	for (const tag of sanitizeRuleIds(dnsSiteRules)) {
		if (existingSiteTags.has(tag)) continue;
		existingSiteTags.add(tag);
		site_rule_sets.push({ tag, type: 'remote', format: 'binary', url: `${SITE_RULE_SET_BASE_URL}${tag}.srs` });
	}

	ruleSets.push(...site_rule_sets, ...ip_rule_sets);

	return { site_rule_sets, ip_rule_sets };
}

export function generateClashRuleSets(selectedRules = [], customRules = [], useMrs = true, { dnsSiteRules = [] } = {}) {
	const ruleDefinitions = resolveClashRuleDefinitions(selectedRules);
	const format = useMrs ? 'mrs' : 'yaml';
	const ext = `.${format}`;
	const defaults = { type: 'http', format, interval: 86400 };

	const createSiteProvider = name => ({
		...defaults,
		behavior: 'domain',
		url: `${CLASH_SITE_RULE_SET_BASE_URL}${CLASH_SITE_SOURCES.get(name) ?? name}${ext}`,
		path: `./ruleset/${name}${ext}`
	});
	const createIpProvider = name => ({
		...defaults,
		behavior: 'ipcidr',
		url: `${CLASH_IP_RULE_SET_BASE_URL}${name}${ext}`,
		path: `./ruleset/${name}-ip${ext}`
	});

	const siteRuleSets = new Set(sanitizeRuleIds(dnsSiteRules).filter(name =>
		Object.hasOwn(CLASH_SITE_RULE_SETS, name) || Object.hasOwn(SITE_RULE_SETS, name) || CLASH_SITE_SOURCES.has(name)
	));
	const ipRuleSets = new Set();

	ruleDefinitions.forEach(rule => {
		rule.site_rules.forEach(siteRule => siteRuleSets.add(siteRule));
		rule.ip_rules.forEach(ipRule => ipRuleSets.add(ipRule));
	});

	for (const rule of customRules ?? []) {
		for (const site of sanitizeRuleIds(rule.site)) siteRuleSets.add(site);
		for (const ip of sanitizeRuleIds(rule.ip)) ipRuleSets.add(ip);
	}

	return {
		site_rule_providers: Object.fromEntries(Array.from(siteRuleSets, name => [name, createSiteProvider(name)])),
		ip_rule_providers: Object.fromEntries(Array.from(ipRuleSets, name => [`${name}-ip`, createIpProvider(name)]))
	};
}
