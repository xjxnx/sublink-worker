export function emitClashRules(rules = [], translator) {
    if (!translator) {
        throw new Error('emitClashRules requires a translator function');
    }
    const results = [];

    rules
        .filter(rule => Array.isArray(rule.src_ip_cidr) && rule.src_ip_cidr.length > 0)
        .forEach(rule => {
            rule.src_ip_cidr.forEach(cidr => {
                if (!cidr) return;
                results.push(`SRC-IP-CIDR,${cidr},${translator('outboundNames.' + rule.outbound)}`);
            });
        });
    rules
        .filter(rule => Array.isArray(rule.domain_suffix) && rule.domain_suffix.length > 0)
        .forEach(rule => {
            rule.domain_suffix.forEach(suffix => {
                results.push(`DOMAIN-SUFFIX,${suffix},${translator('outboundNames.' + rule.outbound)}`);
            });
        });

    rules
        .filter(rule => Array.isArray(rule.domain_keyword) && rule.domain_keyword.length > 0)
        .forEach(rule => {
            rule.domain_keyword.forEach(keyword => {
                results.push(`DOMAIN-KEYWORD,${keyword},${translator('outboundNames.' + rule.outbound)}`);
            });
        });

    rules
        .filter(rule => Array.isArray(rule.site_rules) && rule.site_rules[0])
        .forEach(rule => {
            rule.site_rules.forEach(site => {
                results.push(`RULE-SET,${site},${translator('outboundNames.' + rule.outbound)}`);
            });
        });

    rules
        .filter(rule => Array.isArray(rule.ip_rules) && rule.ip_rules[0])
        .forEach(rule => {
            rule.ip_rules.forEach(ip => {
                // The China IP fallback can classify domains missed by domain rules.
                const shouldResolve = ip === 'cn' && rule.outbound === 'Location:CN';
                const target = translator('outboundNames.' + rule.outbound);
                results.push(`RULE-SET,${ip}-ip,${target}${shouldResolve ? '' : ',no-resolve'}`);
            });
        });

    rules
        .filter(rule => Array.isArray(rule.ip_cidr) && rule.ip_cidr.length > 0)
        .forEach(rule => {
            rule.ip_cidr.forEach(cidr => {
                results.push(`IP-CIDR,${cidr},${translator('outboundNames.' + rule.outbound)},no-resolve`);
            });
        });

    // Keep local destinations ahead of custom and broader routing rules.
    const privateName = translator('outboundNames.Private');
    const privateRules = [
        `RULE-SET,private,${privateName}`,
        `RULE-SET,private-ip,${privateName},no-resolve`
    ].filter(rule => results.includes(rule));
    const orderedRules = [...privateRules, ...results.filter(rule => !privateRules.includes(rule))];

    // Match service-specific rules before the broad China domain and IP rules.
    const chinaName = translator('outboundNames.Location:CN');
    const chinaSiteIndex = orderedRules.indexOf(`RULE-SET,cn,${chinaName}`);
    const nonChinaRule = `RULE-SET,geolocation-!cn,${translator('outboundNames.Non-China')}`;
    if (chinaSiteIndex !== -1 && orderedRules.includes(nonChinaRule)) {
        const [chinaSiteRule] = orderedRules.splice(chinaSiteIndex, 1);
        orderedRules.splice(orderedRules.indexOf(nonChinaRule), 0, chinaSiteRule);
    }
    const chinaIpIndex = orderedRules.indexOf(`RULE-SET,cn-ip,${chinaName}`);
    if (chinaIpIndex !== -1) {
        const [chinaIpRule] = orderedRules.splice(chinaIpIndex, 1);
        orderedRules.push(chinaIpRule);
    }

    // The broader Microsoft rule set can shadow service-specific cloud rules.
    const microsoftName = translator('outboundNames.Microsoft');
    const microsoftIndex = orderedRules.indexOf(`RULE-SET,microsoft,${microsoftName}`);
    if (microsoftIndex === -1) return orderedRules;

    const cloudName = translator('outboundNames.Cloud Services');
    const cloudRules = [`RULE-SET,aws,${cloudName}`, `RULE-SET,azure,${cloudName}`];
    const laterRules = orderedRules.slice(microsoftIndex + 1);
    return [
        ...orderedRules.slice(0, microsoftIndex),
        ...laterRules.filter(rule => cloudRules.includes(rule)),
        orderedRules[microsoftIndex],
        ...laterRules.filter(rule => !cloudRules.includes(rule))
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
