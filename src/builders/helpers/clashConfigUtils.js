const CLASH_IP_ORDER = new Map(['telegram', 'google', 'twitter', 'netflix']
    .map((name, index) => [name, index]));

export function emitClashRules(rules = [], translator) {
    if (!translator) {
        throw new Error('emitClashRules requires a translator function');
    }

    const privateRules = [];
    const sourceRules = [];
    const domainSuffixRules = [];
    const domainKeywordRules = [];
    const siteRules = [];
    const ipRules = [];
    const cidrRules = [];
    const chinaIpRules = [];

    for (const rule of rules) {
        const target = translator('outboundNames.' + rule.outbound);
        for (const cidr of rule.src_ip_cidr ?? []) {
            if (cidr) sourceRules.push(`SRC-IP-CIDR,${cidr},${target}`);
        }
        for (const suffix of rule.domain_suffix ?? []) {
            domainSuffixRules.push(`DOMAIN-SUFFIX,${suffix},${target}`);
        }
        for (const keyword of rule.domain_keyword ?? []) {
            domainKeywordRules.push(`DOMAIN-KEYWORD,${keyword},${target}`);
        }
        for (const site of rule.site_rules ?? []) {
            const bucket = !rule.custom && rule.outbound === 'Private' && site === 'private' ? privateRules : siteRules;
            bucket.push(`RULE-SET,${site},${target}`);
        }
        for (const ip of rule.ip_rules ?? []) {
            const line = `RULE-SET,${ip}-ip,${target}`;
            if (!rule.custom && rule.outbound === 'Private' && ip === 'private') {
                privateRules.push(`${line},no-resolve`);
            } else if (!rule.custom && rule.outbound === 'Location:CN' && ip === 'cn') {
                // The final China IP rule can classify domains missed by domain rules.
                chinaIpRules.push(line);
            } else {
                const priority = rule.custom ? -1 : CLASH_IP_ORDER.get(ip) ?? CLASH_IP_ORDER.size;
                ipRules.push({ line: `${line},no-resolve`, priority });
            }
        }
        for (const cidr of rule.ip_cidr ?? []) {
            cidrRules.push(`IP-CIDR,${cidr},${target},no-resolve`);
        }
    }

    return [
        ...privateRules, ...sourceRules, ...domainSuffixRules, ...domainKeywordRules, ...siteRules,
        ...ipRules.sort((a, b) => a.priority - b.priority).map(rule => rule.line),
        ...cidrRules, ...chinaIpRules
    ];
}

const normalize = (s) => typeof s === 'string' ? s.trim() : s;

export function sanitizeClashProxyGroups(config) {
    const groups = config['proxy-groups'] || [];
    if (!Array.isArray(groups) || groups.length === 0) {
        return;
    }
    const proxyNames = new Set((config.proxies || []).map(p => normalize(p?.name)).filter(Boolean));
    const groupNames = new Set(groups.map(g => normalize(g?.name)).filter(Boolean));
    const validNames = new Set(['DIRECT', 'REJECT'].map(normalize));
    proxyNames.forEach(n => validNames.add(n));
    groupNames.forEach(n => validNames.add(n));

    config['proxy-groups'] = groups.map(group => {
        if (!group || !Array.isArray(group.proxies)) return group;
        const normalizedProxies = group.proxies
            .map(x => typeof x === 'string' ? x.trim() : x)
            .filter(x => typeof x === 'string');
        const seen = new Set();
        const deduped = normalizedProxies.filter(value => {
            if (seen.has(value)) return false;
            seen.add(value);
            return true;
        });

        // If group uses providers, we cannot validate provider node names at build time.
        // Skip filtering to avoid incorrectly removing valid provider nodes.
        if (Array.isArray(group.use) && group.use.length > 0) {
            return { ...group, proxies: deduped };
        }

        const filtered = deduped.filter(x => validNames.has(normalize(x)));
        return { ...group, proxies: filtered };
    });
}
