/**
 * Rule Definitions
 * Contains unified rule structure and predefined rule sets
 */

export const CUSTOM_RULES = [];

const STREAMING_SITE_RULES = ['netflix', 'hulu', 'disney', 'hbo', 'amazon', 'bahamut', 'spotify'];

export const UNIFIED_RULES = [
	{
		name: 'Ad Block',
		site_rules: ['category-ads-all'],
		ip_rules: []
	},
	{
		name: 'AI Services',
		site_rules: ['category-ai-!cn',],
		ip_rules: []
	},
	{
		name: 'Bilibili',
		site_rules: ['bilibili'],
		ip_rules: []
	},
	{
		name: 'Youtube',
		site_rules: ['youtube'],
		ip_rules: []
	},
	{
		name: 'Google',
		site_rules: ['google'],
		ip_rules: ['google']
	},
	{
		name: 'Private',
		site_rules: [],
		clash_site_rules: ['private'],
		ip_rules: ['private']
	},
	{
		name: 'Location:CN',
		site_rules: ['cn'],
		ip_rules: ['cn']
	},
	{
		name: 'Telegram',
		site_rules: ['telegram'],
		ip_rules: ['telegram']
	},
	{
		name: 'Github',
		site_rules: ['github', 'gitlab'],
		ip_rules: []
	},
	{
		name: 'Microsoft',
		site_rules: ['microsoft'],
		ip_rules: []
	},
	{
		name: 'Apple',
		site_rules: ['apple'],
		ip_rules: []
	},
	{
		name: 'Social Media',
		site_rules: ['facebook', 'instagram', 'twitter', 'tiktok', 'linkedin', 'line', 'whatsapp'],
		ip_rules: ['twitter']
	},
	{
		name: 'Streaming',
		site_rules: STREAMING_SITE_RULES,
		clash_site_rules: STREAMING_SITE_RULES.map(site => site === 'amazon' ? 'primevideo' : site),
		ip_rules: ['netflix']
	},
	{
		name: 'Gaming',
		site_rules: ['steam', 'epicgames', 'ea', 'ubisoft', 'blizzard'],
		ip_rules: []
	},
	{
		name: 'Education',
		site_rules: ['coursera', 'edx', 'udemy', 'khanacademy', 'category-scholar-!cn'],
		ip_rules: []
	},
	{
		name: 'Financial',
		site_rules: ['paypal', 'visa', 'mastercard', 'stripe', 'wise'],
		ip_rules: []
	},
	{
		name: 'Cryptocurrency',
		site_rules: ['okx', 'binance', 'gateio', 'kraken'],
		ip_rules: []
	},
	{
		name: 'Cloud Services',
		site_rules: ['aws', 'azure', 'digitalocean', 'heroku', 'dropbox'],
		ip_rules: []
	},
	{
		name: 'Non-China',
		site_rules: ['geolocation-!cn'],
		ip_rules: []
	}
];

const INDIVIDUAL_RULE_CATEGORIES = new Set(['Social Media', 'Streaming', 'Gaming', 'Cryptocurrency']);

export const RULE_OPTIONS = Object.fromEntries(UNIFIED_RULES
	.filter(rule => INDIVIDUAL_RULE_CATEGORIES.has(rule.name))
	.map(rule => [rule.name, rule.site_rules.map(site => ({
		name: `${rule.name}:${site}`,
		label: site,
		parent: rule.name,
		site_rules: [site],
		ip_rules: rule.ip_rules.filter(ip => ip === site)
	}))]));

export const RULE_OPTIONS_BY_NAME = Object.fromEntries(Object.values(RULE_OPTIONS)
	.flat().map(option => [option.name, option]));

// Rule names that should default to DIRECT instead of Node Select
export const DIRECT_DEFAULT_RULES = new Set(['Private', 'Location:CN', 'Bilibili', 'Apple', 'Microsoft']);
export const REJECT_ACTION_RULES = new Set(['Ad Block']);

export const PREDEFINED_RULE_SETS = {
	minimal: ['Location:CN', 'Private', 'Non-China'],
	balanced: ['Location:CN', 'Private', 'Non-China', 'Github', 'Google', 'Youtube', 'AI Services', 'Telegram'],
	comprehensive: UNIFIED_RULES.map(rule => rule.name)
};

// Generate SITE_RULE_SETS and IP_RULE_SETS from UNIFIED_RULES
export const SITE_RULE_SETS = UNIFIED_RULES.reduce((acc, rule) => {
	rule.site_rules.forEach(site_rule => {
		acc[site_rule] = `${site_rule}.srs`;
	});
	return acc;
}, {});

export const IP_RULE_SETS = UNIFIED_RULES.reduce((acc, rule) => {
	rule.ip_rules.forEach(ip_rule => {
		acc[ip_rule] = `${ip_rule}.srs`;
	});
	return acc;
}, {});

// Generate CLASH_SITE_RULE_SETS and CLASH_IP_RULE_SETS for .mrs format
export const CLASH_SITE_RULE_SETS = UNIFIED_RULES.reduce((acc, rule) => {
	(rule.clash_site_rules ?? rule.site_rules).forEach(site_rule => {
		acc[site_rule] = `${site_rule}.mrs`;
	});
	return acc;
}, {});

export const CLASH_IP_RULE_SETS = UNIFIED_RULES.reduce((acc, rule) => {
	rule.ip_rules.forEach(ip_rule => {
		acc[ip_rule] = `${ip_rule}.mrs`;
	});
	return acc;
}, {});
