import yaml from 'js-yaml';
import { CLASH_CONFIG, generateRules, generateClashRuleSets, DIRECT_DEFAULT_RULES, REJECT_ACTION_RULES } from '../config/index.js';
import { BaseConfigBuilder } from './BaseConfigBuilder.js';
import { deepCopy, groupProxiesByCountry, tryDecodeSubscriptionLines } from '../utils.js';
import { addProxyWithDedup } from './helpers/proxyHelpers.js';
import { buildSelectorMembers, buildNodeSelectMembers, buildCustomRuleMembers, uniqueNames } from './helpers/groupBuilder.js';
import { emitClashRules, sanitizeClashProxyGroups } from './helpers/clashConfigUtils.js';
import { normalizeGroupName, findGroupIndexByName } from './helpers/groupNameUtils.js';
import { InvalidConfigError } from '../services/errors.js';
import { parseSocksHttp } from '../parsers/protocols/socksHttpParser.js';

/**
 * Check if the client supports MRS (Meta Rule Set) format
 * MRS is a binary format supported by Clash Meta/mihomo
 * Legacy Clash clients need YAML format instead
 * @param {string} userAgent - Client User-Agent string
 * @returns {boolean} - True if client supports MRS format
 */
function supportsMrsFormat(userAgent) {
    if (!userAgent) return true; // Default to mrs for unknown clients
    const ua = userAgent.toLowerCase();
    
    // Clients confirmed to support MRS format (Clash Meta/mihomo based)
    if (ua.includes('mihomo') || 
        ua.includes('meta') ||           // clash.meta, clashx meta, meta-for-android, etc.
        ua.includes('clash-verge') ||
        ua.includes('stash') ||
        ua.includes('verge')) {
        return true;
    }
    
    // Legacy clients that don't support MRS format
    if (ua.includes('merlin') ||
        ua.includes('clashforwindows') ||
        ua.includes('clashforandroid') ||
        ua.includes('clash/')) {         // 老版本Clash核心 (Clash/v1.x.x)
        return false;
    }
    
    // Default: use mrs for unknown clients (most modern clients support it)
    return true;
}

function getClashUdpValue(proxy, defaultEnabled = true) {
    if (typeof proxy?.udp !== 'undefined') {
        return proxy.udp;
    }
    return defaultEnabled;
}

function prioritizeSocksHttpNodes(config, translator) {
    const proxies = config.proxies || [];
    const preferredNames = new Set(proxies
        .filter(proxy => proxy?.type === 'socks5' || proxy?.type === 'http')
        .map(proxy => proxy.name));
    if (preferredNames.size === 0) return;

    const nodeNames = new Set(proxies.map(proxy => proxy?.name));
    const excludedNames = new Set(['Auto Select', 'Private', 'Location:CN', 'Github', 'Telegram', 'Fall Back']
        .map(key => normalizeGroupName(translator(`outboundNames.${key}`))));

    for (const group of config['proxy-groups'] || []) {
        if (group?.type !== 'select' || !Array.isArray(group.proxies) || excludedNames.has(normalizeGroupName(group.name))) continue;
        const preferred = group.proxies.filter(name => preferredNames.has(name));
        if (preferred.length === 0) continue;
        const orderedNodes = [
            ...preferred,
            ...group.proxies.filter(name => nodeNames.has(name) && !preferredNames.has(name))
        ];
        let index = 0;
        // Reorder only node slots so group entrances and special actions keep their positions.
        group.proxies = group.proxies.map(name => nodeNames.has(name) ? orderedNodes[index++] : name);
    }
}

// Desired top-level key order for the emitted Clash YAML. Keys not listed here are
// appended afterwards in their existing insertion order.
const CLASH_KEY_ORDER = [
    'port',
    'socks-port',
    'redir-port',
    'tproxy-port',
    'mixed-port',
    'allow-lan',
    'bind-address',
    'mode',
    'log-level',
    'ipv6',
    'geodata-mode',
    'geo-auto-update',
    'geodata-loader',
    'geo-update-interval',
    'geox-url',
    'external-controller',
    'external-ui',
    'external-ui-name',
    'external-ui-url',
    'secret',
    'sniffer',
    'dns',
    'listeners',
    'proxy-providers',
    'proxies',
    'proxy-groups',
    'rules',
    'rule-providers'
];

// flowLevel:0 collapses each proxy (including nested maps like reality-opts) onto a
// single line; lineWidth:-1 prevents js-yaml from wrapping long values.
function dumpProxyEntry(proxy) {
    return yaml.dump(proxy, { flowLevel: 0, lineWidth: -1 }).trim();
}

function dumpRuleProvidersWithAnchors(providers, anchorKey) {
    const entries = Object.entries(providers);
    const { type, format, interval } = entries[0][1];
    const defaults = { type, format, interval };
    const behaviors = new Set(entries.map(([, provider]) => provider.behavior));

    // js-yaml quotes merge keys and aliases supplied as plain strings.
    let out = `${anchorKey}:\n  common: &rule-common\n`;
    out += yaml.dump(defaults).replace(/^(?=.)/gm, '    ');
    for (const behavior of behaviors) {
        out += `  ${behavior}: &rule-${behavior}\n    <<: *rule-common\n    behavior: ${behavior}\n`;
    }

    out += 'rule-providers:\n';
    for (const [name, { behavior, ...fields }] of entries) {
        for (const [key, value] of Object.entries(defaults)) {
            if (fields[key] === value) delete fields[key];
        }
        out += yaml.dump({ [name]: fields }, { lineWidth: -1 }).replace(/^(?=.)/gm, '  ');
        out += `    <<: *rule-${behavior}\n`;
    }
    return out;
}

// Serialize config with explicit key ordering and one-line flow-style proxies.
function dumpClashConfig(config, useRuleAnchors) {
    const orderedKeys = [
        ...CLASH_KEY_ORDER.filter(key => key in config),
        ...Object.keys(config).filter(key => !CLASH_KEY_ORDER.includes(key))
    ];
    let out = '';
    for (const key of orderedKeys) {
        const value = config[key];
        if (key === 'rule-providers' && useRuleAnchors && Object.keys(value).length > 0) {
            let anchorKey = 'rule-anchor';
            while (Object.hasOwn(config, anchorKey)) anchorKey += '-sublink';
            out += dumpRuleProvidersWithAnchors(value, anchorKey);
        } else if (key === 'proxies') {
            if (!Array.isArray(value) || value.length === 0) {
                out += 'proxies: []\n';
            } else {
                out += 'proxies:\n' + value.map(p => `  - ${dumpProxyEntry(p)}`).join('\n') + '\n';
            }
        } else {
            out += yaml.dump({ [key]: value });
        }
    }
    return out;
}

const MULTI_PORT_GLOBAL_GROUP = '全部节点';
const CHAIN_PROXY_GROUP = '🗺️ 前置代理';

// Returns sanitized {basePort, count} or null when input is invalid; invalid input is ignored, not an error.
function normalizeMultiPortOptions(options) {
    if (!options || options.enabled !== true) return null;
    const basePort = Number(options.basePort);
    const count = Number(options.count);
    if (!Number.isInteger(basePort) || basePort < 1024 || basePort > 65500) return null;
    if (!Number.isInteger(count) || count < 1 || count > 50) return null;
    if (basePort + count - 1 > 65535) return null;
    return { basePort, count };
}

// Append Clash Meta listeners + per-port select groups so each port maps to its own outbound group.
function appendMultiPortListeners(config, options) {
    const normalized = normalizeMultiPortOptions(options);
    if (!normalized) return;
    const { basePort, count } = normalized;

    const listeners = [];
    const portGroups = [];
    for (let i = 0; i < count; i++) {
        const port = basePort + i;
        const groupName = `${port}组`;
        listeners.push({
            name: `port${port}`,
            type: 'mixed',
            port,
            listen: '0.0.0.0',
            proxy: groupName
        });
        portGroups.push({
            name: groupName,
            type: 'select',
            proxies: [MULTI_PORT_GLOBAL_GROUP]
        });
    }
    const globalGroup = {
        name: MULTI_PORT_GLOBAL_GROUP,
        type: 'select',
        'include-all': true,
        filter: '^(?!直连).*'
    };

    // formatConfig() can run more than once per request, so strip our prior output before re-adding to stay idempotent.
    const listenerNames = new Set(listeners.map(l => l.name));
    const groupNames = new Set([...portGroups.map(g => g.name), MULTI_PORT_GLOBAL_GROUP]);
    const existingListeners = Array.isArray(config.listeners)
        ? config.listeners.filter(l => !listenerNames.has(l?.name))
        : [];
    const existingGroups = Array.isArray(config['proxy-groups'])
        ? config['proxy-groups'].filter(g => !groupNames.has(g?.name))
        : [];

    config['proxy-groups'] = [...existingGroups, ...portGroups, globalGroup];
    // Newly added key dumps last, keeping listeners at the YAML document tail.
    config.listeners = [...existingListeners, ...listeners];
}

export class ClashConfigBuilder extends BaseConfigBuilder {
    constructor(inputString, selectedRules, customRules, baseConfig, lang, userAgent, groupByCountry = false, enableClashUI = false, externalController, externalUiDownloadUrl, includeAutoSelect = true, multiPortOptions = null) {
        super(inputString, baseConfig || CLASH_CONFIG, lang, userAgent, groupByCountry, includeAutoSelect);
        if (!baseConfig && !supportsMrsFormat(userAgent)) {
            // Legacy Clash treats filters as domains and requires scalar nameserver policies.
            const dns = this.config.dns;
            dns['fake-ip-filter'] = dns['fake-ip-filter'].filter(pattern => !pattern.startsWith('rule-set:'));
            delete dns['nameserver-policy'];
            delete dns['respect-rules'];
            delete dns['proxy-server-nameserver'];
            delete dns['direct-nameserver'];
        }
        this.selectedRules = selectedRules;
        this.customRules = customRules;
        this.countryGroupNames = [];
        this.manualGroupName = null;
        this.enableClashUI = enableClashUI;
        this.externalController = externalController;
        this.externalUiDownloadUrl = externalUiDownloadUrl;
        this.multiPortOptions = multiPortOptions;
        this.chainProxies = [];
        this.chainProxyGroupNames = [];
    }

    /**
     * Check if subscription format is compatible for use as Clash proxy-provider
     * @param {'clash'|'singbox'|'unknown'} format - Detected subscription format
     * @returns {boolean} - True if format is Clash YAML
     */
    isCompatibleProviderFormat(format) {
        // Stash cannot filter provider members by protocol, so chain pools need resolved nodes.
        const needsResolvedChainNodes = this.chainProxyOptions?.enabled === true && this.isStashClient();
        return format === 'clash' && !needsResolvedChainNodes;
    }

    isStashClient() {
        // A custom upstream UA must not change the consuming client's chain format.
        return /stash/i.test(this.chainProxyOptions?.clientUserAgent || this.userAgent || '');
    }

    /**
     * Generate proxy-providers configuration from collected URLs
     * @returns {object} - proxy-providers object
     */
    generateProxyProviders() {
        const providers = {};
        const existingProviders = this.getExistingProviderNames();
        this.getAutoProviderDescriptors(existingProviders).forEach(({ name, url }) => {
            providers[name] = {
                type: 'http',
                url: url,
                // Upstreams may select the payload format by User-Agent on every refresh.
                ...(this.userAgent ? { header: { 'User-Agent': [this.userAgent] } } : {}),
                path: `./proxy_providers/${name}.yaml`,
                interval: 3600,
                'health-check': {
                    enable: true,
                    url: 'https://www.gstatic.com/generate_204',
                    interval: 300,
                    timeout: 5000,
                    lazy: true
                }
            };
        });
        return providers;
    }

    /**
     * Get list of provider names
     * @returns {string[]} - Array of provider names
     */
    getProviderNames() {
        return this.getAutoProviderDescriptors(this.getExistingProviderNames()).map(provider => provider.name);
    }

    getExistingProviderNames() {
        return this.config?.['proxy-providers'] && typeof this.config['proxy-providers'] === 'object'
            ? Object.keys(this.config['proxy-providers'])
            : [];
    }

    /**
     * Get all provider names (user-defined + auto-generated)
     * @returns {string[]} - Array of provider names
     */
    getAllProviderNames() {
        const existingProviders = this.getExistingProviderNames();
        const autoProviders = this.getProviderNames();
        return [...new Set([...existingProviders, ...autoProviders])];
    }

    getProxies() {
        return this.config.proxies || [];
    }

    async parseCustomItems() {
        const items = await super.parseCustomItems();
        if (this.chainProxyOptions?.enabled !== true) return items;
        const chainItems = (this.chainProxyOptions.input || '').split(/\r?\n/)
            .map(line => line.trim()).filter(Boolean)
            .flatMap(line => tryDecodeSubscriptionLines(line))
            .map(line => ({ ...parseSocksHttp(line), 'dialer-proxy': CHAIN_PROXY_GROUP }));
        this.chainProxyItems = new WeakSet(chainItems);
        return [...items, ...chainItems];
    }

    getProxyName(proxy) {
        return proxy.name;
    }

    convertProxy(proxy) {
        switch (proxy.type) {
            case 'socks':
            case 'http': {
                const convertedProxy = {
                    name: proxy.tag,
                    type: proxy.type === 'socks' ? 'socks5' : 'http',
                    server: proxy.server,
                    port: proxy.server_port,
                    ...(proxy.username !== undefined ? { username: proxy.username } : {}),
                    ...(proxy.password !== undefined ? { password: proxy.password } : {}),
                    ...(proxy.type === 'socks' ? { udp: getClashUdpValue(proxy) } : {}),
                    ...(proxy.tls?.enabled ? { tls: true } : {}),
                    ...(proxy.tls?.server_name ? { sni: proxy.tls.server_name } : {}),
                    ...(proxy.tls?.insecure !== undefined ? { 'skip-cert-verify': proxy.tls.insecure } : {}),
                    ...(proxy['dialer-proxy'] ? { 'dialer-proxy': proxy['dialer-proxy'] } : {})
                };
                if (this.chainProxyItems?.has(proxy)) this.chainProxies.push(convertedProxy);
                return convertedProxy;
            }
            case 'shadowsocks':
                return {
                    name: proxy.tag,
                    type: 'ss',
                    server: proxy.server,
                    port: proxy.server_port,
                    cipher: proxy.method,
                    password: proxy.password,
                    udp: getClashUdpValue(proxy),
                    ...(proxy.plugin ? { plugin: proxy.plugin } : {}),
                    ...(proxy.plugin_opts ? { 'plugin-opts': proxy.plugin_opts } : {})
                };
            case 'vmess':
                return {
                    name: proxy.tag,
                    type: proxy.type,
                    server: proxy.server,
                    port: proxy.server_port,
                    uuid: proxy.uuid,
                    alterId: proxy.alter_id ?? 0,
                    cipher: proxy.security,
                    tls: proxy.tls?.enabled || false,
                    servername: proxy.tls?.server_name || '',
                    'skip-cert-verify': !!proxy.tls?.insecure,
                    network: proxy.transport?.type || proxy.network || 'tcp',
                    'ws-opts': proxy.transport?.type === 'ws'
                        ? {
                            path: proxy.transport.path,
                            headers: proxy.transport.headers
                        }
                        : undefined,
                    'http-opts': proxy.transport?.type === 'http'
                        ? (() => {
                            const opts = {
                                method: proxy.transport.method || 'GET',
                                path: Array.isArray(proxy.transport.path) ? proxy.transport.path : [proxy.transport.path || '/'],
                            };
                            if (proxy.transport.headers && Object.keys(proxy.transport.headers).length > 0) {
                                opts.headers = proxy.transport.headers;
                            }
                            return opts;
                        })()
                        : undefined,
                    'grpc-opts': proxy.transport?.type === 'grpc'
                        ? {
                            'grpc-service-name': proxy.transport.service_name
                        }
                        : undefined,
                    'h2-opts': proxy.transport?.type === 'h2'
                        ? {
                            path: proxy.transport.path,
                            host: proxy.transport.host
                        }
                        : undefined,
                    udp: getClashUdpValue(proxy)
                };
            case 'vless':
                return {
                    name: proxy.tag,
                    type: proxy.type,
                    server: proxy.server,
                    port: proxy.server_port,
                    uuid: proxy.uuid,
                    cipher: proxy.security,
                    tls: proxy.tls?.enabled || false,
                    'client-fingerprint': proxy.tls?.utls?.fingerprint,
                    servername: proxy.tls?.server_name || '',
                    network: proxy.transport?.type || 'tcp',
                    'ws-opts': proxy.transport?.type === 'ws' ? {
                        path: proxy.transport.path,
                        headers: proxy.transport.headers
                    } : undefined,
                    'reality-opts': proxy.tls?.reality?.enabled ? {
                        'public-key': proxy.tls.reality.public_key,
                        'short-id': proxy.tls.reality.short_id,
                    } : undefined,
                    'grpc-opts': proxy.transport?.type === 'grpc' ? {
                        'grpc-service-name': proxy.transport.service_name,
                    } : undefined,
                    tfo: proxy.tcp_fast_open,
                    'skip-cert-verify': !!proxy.tls?.insecure,
                    udp: getClashUdpValue(proxy),
                    ...(proxy.alpn ? { alpn: proxy.alpn } : {}),
                    ...(proxy.packet_encoding ? { 'packet-encoding': proxy.packet_encoding } : {}),
                    'flow': proxy.flow ?? undefined,
                };
            case 'hysteria2':
                return {
                    name: proxy.tag,
                    type: proxy.type,
                    server: proxy.server,
                    port: proxy.server_port,
                    ...(proxy.ports ? { ports: proxy.ports } : {}),
                    obfs: proxy.obfs?.type,
                    'obfs-password': proxy.obfs?.password,
                    password: proxy.password,
                    auth: proxy.auth,
                    up: proxy.up,
                    down: proxy.down,
                    'recv-window-conn': proxy.recv_window_conn,
                    sni: proxy.tls?.server_name || '',
                    'skip-cert-verify': !!proxy.tls?.insecure,
                    ...(proxy.hop_interval !== undefined ? { 'hop-interval': proxy.hop_interval } : {}),
                    ...(proxy.alpn ? { alpn: proxy.alpn } : {}),
                    ...(proxy.fast_open !== undefined ? { 'fast-open': proxy.fast_open } : {}),
                };
            case 'trojan':
                return {
                    name: proxy.tag,
                    type: proxy.type,
                    server: proxy.server,
                    port: proxy.server_port,
                    password: proxy.password,
                    cipher: proxy.security,
                    tls: proxy.tls?.enabled || false,
                    'client-fingerprint': proxy.tls?.utls?.fingerprint,
                    sni: proxy.tls?.server_name || '',
                    network: proxy.transport?.type || 'tcp',
                    'ws-opts': proxy.transport?.type === 'ws' ? {
                        path: proxy.transport.path,
                        headers: proxy.transport.headers
                    } : undefined,
                    'reality-opts': proxy.tls?.reality?.enabled ? {
                        'public-key': proxy.tls.reality.public_key,
                        'short-id': proxy.tls.reality.short_id,
                    } : undefined,
                    'grpc-opts': proxy.transport?.type === 'grpc' ? {
                        'grpc-service-name': proxy.transport.service_name,
                    } : undefined,
                    tfo: proxy.tcp_fast_open,
                    'skip-cert-verify': !!proxy.tls?.insecure,
                    ...(proxy.alpn ? { alpn: proxy.alpn } : {}),
                    'flow': proxy.flow ?? undefined,
                    udp: getClashUdpValue(proxy),
                };
            case 'tuic':
                return {
                    name: proxy.tag,
                    type: proxy.type,
                    server: proxy.server,
                    port: proxy.server_port,
                    uuid: proxy.uuid,
                    password: proxy.password,
                    'congestion-controller': proxy.congestion_control,
                    'skip-cert-verify': !!proxy.tls?.insecure,
                    ...(proxy.disable_sni !== undefined ? { 'disable-sni': proxy.disable_sni } : {}),
                    ...(proxy.tls?.alpn ? { alpn: proxy.tls.alpn } : {}),
                    'sni': proxy.tls?.server_name,
                    'udp-relay-mode': proxy.udp_relay_mode || 'native',
                    ...(proxy.zero_rtt !== undefined ? { 'zero-rtt': proxy.zero_rtt } : {}),
                    ...(proxy.reduce_rtt !== undefined ? { 'reduce-rtt': proxy.reduce_rtt } : {}),
                    ...(proxy.fast_open !== undefined ? { 'fast-open': proxy.fast_open } : {}),
                };
            case 'anytls':
                return {
                    name: proxy.tag,
                    type: 'anytls',
                    server: proxy.server,
                    port: proxy.server_port,
                    password: proxy.password,
                    udp: getClashUdpValue(proxy),
                    ...(proxy.tls?.utls?.fingerprint ? { 'client-fingerprint': proxy.tls.utls.fingerprint } : {}),
                    ...(proxy.tls?.server_name ? { sni: proxy.tls.server_name } : {}),
                    ...(proxy.tls?.insecure !== undefined ? { 'skip-cert-verify': !!proxy.tls.insecure } : {}),
                    ...(proxy.tls?.alpn ? { alpn: proxy.tls.alpn } : {}),
                    ...(proxy['idle-session-check-interval'] !== undefined ? { 'idle-session-check-interval': proxy['idle-session-check-interval'] } : {}),
                    ...(proxy['idle-session-timeout'] !== undefined ? { 'idle-session-timeout': proxy['idle-session-timeout'] } : {}),
                    ...(proxy['min-idle-session'] !== undefined ? { 'min-idle-session': proxy['min-idle-session'] } : {}),
                };
            default:
                return proxy; // Return as-is if no specific conversion is defined
        }
    }

    addProxyToConfig(proxy) {
        this.config.proxies = this.config.proxies || [];
        addProxyWithDedup(this.config.proxies, proxy, {
            getName: (item) => item?.name,
            setName: (item, name) => {
                if (item) item.name = name;
            },
            isSame: (a = {}, b = {}) => {
                const { name: _name, ...restOfProxy } = b;
                const { name: __name, ...restOfExisting } = a;
                // Assigned pool names must not change node identity when the builder is reused.
                if (this.chainProxies.includes(a)) restOfExisting['dialer-proxy'] = CHAIN_PROXY_GROUP;
                if (this.chainProxies.includes(b)) restOfProxy['dialer-proxy'] = CHAIN_PROXY_GROUP;
                return JSON.stringify(restOfProxy) === JSON.stringify(restOfExisting);
            }
        });
    }

    hasProxyGroup(name) {
        const target = normalizeGroupName(name);
        return (this.config['proxy-groups'] || []).some(group => group && normalizeGroupName(group.name) === target);
    }

    hasSelectableSources(proxyList = []) {
        return uniqueNames(proxyList).length > 0 || this.getAllProviderNames().length > 0;
    }

    shouldIncludeAutoSelectGroup(proxyList = []) {
        return this.includeAutoSelect && this.hasSelectableSources(proxyList);
    }

    addAutoSelectGroup(proxyList) {
        if (!this.includeAutoSelect) return;
        this.config['proxy-groups'] = this.config['proxy-groups'] || [];
        const autoName = this.t('outboundNames.Auto Select');
        if (this.hasProxyGroup(autoName)) return;
        const providerNames = this.getAllProviderNames();
        if (uniqueNames(proxyList).length === 0 && providerNames.length === 0) return;

        const group = {
            name: autoName,
            type: 'url-test',
            proxies: deepCopy(uniqueNames(proxyList)),
            url: 'https://www.gstatic.com/generate_204',
            interval: 300,
            lazy: false
        };

        if (providerNames.length > 0) {
            group.use = providerNames;
        }

        this.config['proxy-groups'].push(group);
    }

    addNodeSelectGroup(proxyList) {
        this.config['proxy-groups'] = this.config['proxy-groups'] || [];
        const nodeName = this.t('outboundNames.Node Select');
        if (this.hasProxyGroup(nodeName)) return;
        const list = buildNodeSelectMembers({
            proxyList,
            translator: this.t,
            groupByCountry: this.groupByCountry,
            manualGroupName: this.manualGroupName,
            countryGroupNames: this.countryGroupNames,
            includeAutoSelect: this.shouldIncludeAutoSelectGroup(proxyList)
        });

        const group = {
            type: "select",
            name: nodeName,
            proxies: list
        };

        // Add 'use' field if we have proxy-providers
        const providerNames = this.getAllProviderNames();
        if (providerNames.length > 0) {
            group.use = providerNames;
        }

        this.config['proxy-groups'].unshift(group);
    }

    buildSelectGroupMembers(proxyList = []) {
        return buildSelectorMembers({
            proxyList,
            translator: this.t,
            groupByCountry: this.groupByCountry,
            manualGroupName: this.manualGroupName,
            countryGroupNames: this.countryGroupNames,
            includeAutoSelect: this.shouldIncludeAutoSelectGroup(proxyList)
        });
    }

    getOutboundsList() {
        return uniqueNames(generateRules(this.selectedRules, [], { clash: true }).map(rule => rule.outbound));
    }

    addOutboundGroups(outbounds, proxyList) {
        const nodeSelectName = this.t('outboundNames.Node Select');
        outbounds.forEach(outbound => {
            if (outbound !== nodeSelectName) {
                const name = this.t(`outboundNames.${outbound}`);
                if (!this.hasProxyGroup(name)) {
                    const rejectByDefault = REJECT_ACTION_RULES.has(outbound);
                    let proxies = rejectByDefault
                        ? ['REJECT', 'DIRECT', nodeSelectName]
                        : this.buildSelectGroupMembers(proxyList);
                    // Domestic Apple and Microsoft traffic is already handled by the China exceptions.
                    if (DIRECT_DEFAULT_RULES.has(outbound) && outbound !== 'Apple' && outbound !== 'Microsoft') {
                        proxies = ['DIRECT', ...proxies.filter(p => p !== 'DIRECT')];
                    }
                    const group = {
                        type: "select",
                        name,
                        proxies
                    };
                    // Provider nodes are selectable through Node Select in reject-first groups.
                    const providerNames = rejectByDefault ? [] : this.getAllProviderNames();
                    if (providerNames.length > 0) {
                        group.use = providerNames;
                    }
                    this.config['proxy-groups'].push(group);
                }
            }
        });
    }

    addCustomRuleGroups(proxyList) {
        if (Array.isArray(this.customRules)) {
            this.customRules.forEach(rule => {
                const name = this.t(`outboundNames.${rule.name}`);
                if (!this.hasProxyGroup(name)) {
                    const proxies = buildCustomRuleMembers({
                        proxyList,
                        translator: this.t,
                        manualGroupName: this.manualGroupName,
                        includeAutoSelect: this.shouldIncludeAutoSelectGroup(proxyList)
                    });
                    const group = {
                        type: "select",
                        name,
                        proxies
                    };
                    // Add 'use' field if we have proxy-providers
                    const providerNames = this.getAllProviderNames();
                    if (providerNames.length > 0) {
                        group.use = providerNames;
                    }
                    this.config['proxy-groups'].push(group);
                }
            });
        }
    }

    addFallBackGroup(proxyList) {
        const name = this.t('outboundNames.Fall Back');
        if (this.hasProxyGroup(name)) return;
        const proxies = this.buildSelectGroupMembers(proxyList);
        const group = {
            type: "select",
            name,
            proxies
        };
        // Add 'use' field if we have proxy-providers
        const providerNames = this.getAllProviderNames();
        if (providerNames.length > 0) {
            group.use = providerNames;
        }
        this.config['proxy-groups'].push(group);
    }

    addCountryGroups() {
        const proxies = this.getProxies();
        const countryGroups = groupProxiesByCountry(proxies, {
            getName: proxy => this.getProxyName(proxy)
        });

        const existingNames = new Set((this.config['proxy-groups'] || []).map(g => normalizeGroupName(g?.name)).filter(Boolean));

        const manualProxyNames = proxies.map(p => p?.name).filter(Boolean);
        const manualGroupName = manualProxyNames.length > 0 ? this.t('outboundNames.Manual Switch') : null;
        if (manualGroupName) {
            const manualNorm = normalizeGroupName(manualGroupName);
            if (!existingNames.has(manualNorm)) {
                const group = {
                    name: manualGroupName,
                    type: 'select',
                    proxies: manualProxyNames
                };
                // Add 'use' field if we have proxy-providers
                const providerNames = this.getAllProviderNames();
                if (providerNames.length > 0) {
                    group.use = providerNames;
                }
                this.config['proxy-groups'].push(group);
                existingNames.add(manualNorm);
            }
        }

        const countries = Object.keys(countryGroups).sort((a, b) => a.localeCompare(b));
        const countryGroupNames = [];

        countries.forEach(country => {
            const { emoji, name, proxies } = countryGroups[country];
            const groupName = `${emoji} ${name}`;
            const norm = normalizeGroupName(groupName);
            if (!existingNames.has(norm)) {
                const group = {
                    name: groupName,
                    type: 'url-test',
                    proxies: proxies,
                    url: 'https://www.gstatic.com/generate_204',
                    interval: 300,
                    lazy: false
                };
                // Add 'use' field if we have proxy-providers
                const providerNames = this.getAllProviderNames();
                if (providerNames.length > 0) {
                    group.use = providerNames;
                }
                this.config['proxy-groups'].push(group);
                existingNames.add(norm);
            }
            countryGroupNames.push(groupName);
        });

        const nodeSelectGroup = this.config['proxy-groups'].find(g => g && g.name === this.t('outboundNames.Node Select'));
        if (nodeSelectGroup && Array.isArray(nodeSelectGroup.proxies)) {
            const rebuilt = buildNodeSelectMembers({
                proxyList: [],
                translator: this.t,
                groupByCountry: true,
                manualGroupName,
                countryGroupNames,
                includeAutoSelect: this.shouldIncludeAutoSelectGroup(this.getProxyList())
            });
            nodeSelectGroup.proxies = rebuilt;
        }
        this.countryGroupNames = countryGroupNames;
        this.manualGroupName = manualGroupName;
    }

    /**
     * Merge user-defined proxy groups with system-generated ones
     * Handles same-name groups by merging proxies/use fields and preserving user settings
     * @param {Array} userGroups - User-defined proxy groups from input config
     */
    mergeUserProxyGroups(userGroups) {
        if (!Array.isArray(userGroups)) return;

        const proxyList = this.getProxyList();
        const allProviderNames = new Set(this.getAllProviderNames());

        // Build valid reference set (proxies, groups, special names)
        const groupNames = new Set(
            (this.config['proxy-groups'] || [])
                .map(g => normalizeGroupName(g?.name))
                .filter(Boolean)
        );
        const validRefs = new Set(['DIRECT', 'REJECT']);
        proxyList.forEach(n => validRefs.add(n));
        groupNames.forEach(n => validRefs.add(n));

        userGroups.forEach(userGroup => {
            if (!userGroup?.name) return;

            const existingIndex = findGroupIndexByName(
                this.config['proxy-groups'],
                userGroup.name
            );

            if (existingIndex >= 0) {
                // Merge with existing system group
                const existing = this.config['proxy-groups'][existingIndex];

                // Merge 'use' field (provider references)
                if (Array.isArray(userGroup.use) && userGroup.use.length > 0) {
                    const validUserProviders = userGroup.use.filter(p => allProviderNames.has(p));
                    existing.use = [...new Set([
                        ...(existing.use || []),
                        ...validUserProviders
                    ])];
                }

                // Merge 'proxies' field - validate references first
                if (Array.isArray(userGroup.proxies)) {
                    const validUserProxies = userGroup.proxies.filter(p => validRefs.has(p));
                    existing.proxies = [...new Set([
                        ...(existing.proxies || []),
                        ...validUserProxies
                    ])];
                }

                // Preserve user's custom settings (url, interval)
                if (userGroup.url) existing.url = userGroup.url;
                if (typeof userGroup.interval === 'number') existing.interval = userGroup.interval;
                if (typeof userGroup.lazy === 'boolean') existing.lazy = userGroup.lazy;
            } else {
                // New user-defined group - validate and add
                const newGroup = { ...userGroup };

                // Validate proxies references
                if (Array.isArray(newGroup.proxies)) {
                    newGroup.proxies = newGroup.proxies.filter(p => validRefs.has(p));
                }

                // Validate use (provider) references
                if (Array.isArray(newGroup.use)) {
                    newGroup.use = newGroup.use.filter(p => allProviderNames.has(p));
                }

                if ((newGroup.proxies?.length > 0) || (newGroup.use?.length > 0) || newGroup.type) {
                    this.config['proxy-groups'].push(newGroup);
                }
            }
        });
    }

    /**
     * Reject invalid proxy groups before final output.
     * Why: empty groups make Clash reject the whole config, so we should fail fast
     * instead of masking the upstream merge/parsing problem.
     */
    validateProxyGroups() {
        (this.config['proxy-groups'] || []).forEach(group => {
            const requiresMembers = group?.type === 'url-test' || group?.type === 'fallback';
            if (!requiresMembers) {
                return;
            }

            const hasProxyRefs = Array.isArray(group.proxies) && group.proxies.length > 0;
            const hasProviderRefs = Array.isArray(group.use) && group.use.length > 0;
            if (hasProxyRefs || hasProviderRefs) {
                return;
            }

            const groupName = group?.name || '(unnamed group)';
            throw new InvalidConfigError(
                `Invalid proxy group "${groupName}": type "${group.type}" requires at least one proxy or provider reference`
            );
        });
    }

    // 生成规则
    generateRules() {
        return generateRules(this.selectedRules, this.customRules, { clash: true });
    }

    formatConfig() {
        const rules = this.generateRules();
        const useMrs = supportsMrsFormat(this.userAgent);
        const dns = this.config.dns;
        // DNS can still depend on a provider whose routing category is disabled.
        const fakeIpFilters = Array.isArray(dns?.['fake-ip-filter']) ? dns['fake-ip-filter'] : [];
        const policyKeys = ['nameserver-policy', 'proxy-server-nameserver-policy']
            .flatMap(key => Object.keys(dns?.[key] ?? {}));
        const domains = dns?.['fake-ip-filter-mode'] === 'rule' ? policyKeys : [...fakeIpFilters, ...policyKeys];
        const dnsReferences = domains
            .filter(reference => typeof reference === 'string' && /^rule-set:/i.test(reference))
            .flatMap(reference => reference.slice('rule-set:'.length).split(',').map(name => name.trim()));
        if (dns?.['fake-ip-filter-mode'] === 'rule') {
            for (const filter of fakeIpFilters) {
                if (typeof filter !== 'string') continue;
                const [type, provider] = filter.split(',').map(part => part.trim());
                if (type === 'RULE-SET' && provider) dnsReferences.push(provider);
            }
        }
        const { site_rule_providers, ip_rule_providers } = generateClashRuleSets(
            this.selectedRules, this.customRules, useMrs, { dnsSiteRules: dnsReferences }
        );
        this.config['rule-providers'] = {
            ...site_rule_providers,
            ...ip_rule_providers
        };
        const ruleResults = emitClashRules(rules, this.t);

        // Add proxy-providers if we have any
        if (this.providerUrls.length > 0) {
            this.config['proxy-providers'] = {
                ...this.config['proxy-providers'],
                ...this.generateProxyProviders()
            };
        }

        if (this.chainProxyOptions?.enabled === true) {
            if (this.getProxies().some(proxy => proxy.name === CHAIN_PROXY_GROUP)) {
                throw new InvalidConfigError(`Proxy name "${CHAIN_PROXY_GROUP}" is reserved for the chain proxy group`);
            }
            this.config['proxy-groups'] = (this.config['proxy-groups'] || []).filter(group => !this.chainProxyGroupNames.includes(group.name));
            this.chainProxyGroupNames = [];
            const usedNames = new Set([
                ...this.getProxies().map(proxy => proxy.name),
                ...this.config['proxy-groups'].map(group => group.name)
            ]);
            this.chainProxies.filter(proxy => this.getProxies().includes(proxy)).forEach(proxy => {
                const baseName = `${CHAIN_PROXY_GROUP}-${Array.from(proxy.name).slice(0, 8).join('')}`;
                let name = baseName;
                let suffix = 2;
                // Truncated names can collide, but each exit needs its own independently selectable pool.
                while (usedNames.has(name)) name = `${baseName}-${suffix++}`;
                usedNames.add(name);
                proxy['dialer-proxy'] = name;
                this.chainProxyGroupNames.push(name);
                this.config['proxy-groups'].push({
                    name,
                    type: 'select',
                    ...(this.isStashClient() ? {
                        // Explicit membership also keeps the chain acyclic on clients without exclude-type.
                        proxies: this.getProxies()
                            .filter(proxy => !['socks', 'socks5', 'http'].includes(String(proxy.type).toLowerCase()) && !proxy.name.startsWith('直连'))
                            .map(proxy => proxy.name)
                    } : {
                        'include-all': true,
                        filter: '^(?!直连).*',
                        'exclude-type': 'Socks5|Http'
                    })
                });
            });
        }

        sanitizeClashProxyGroups(this.config);
        prioritizeSocksHttpNodes(this.config, this.t);
        this.validateProxyGroups();

        this.config.rules = [
            ...ruleResults,
            `MATCH,${this.t('outboundNames.Fall Back')}`
        ];

        // Enable Clash UI (external controller/dashboard) when requested or when custom UI params are provided
        if (this.enableClashUI || this.externalController || this.externalUiDownloadUrl) {
            const defaultController = '0.0.0.0:9090';
            const defaultUiPath = './ui';
            const defaultUiName = 'zashboard';
            const defaultUiUrl = 'https://gh-proxy.com/https://github.com/Zephyruso/zashboard/archive/refs/heads/gh-pages.zip';
            const defaultSecret = '';

            const controller = this.externalController || this.config['external-controller'] || defaultController;
            const uiPath = this.config['external-ui'] || defaultUiPath;
            const uiName = this.config['external-ui-name'] || defaultUiName;
            const uiUrl = this.externalUiDownloadUrl || this.config['external-ui-url'] || defaultUiUrl;
            const secret = this.config['secret'] ?? defaultSecret;

            this.config['external-controller'] = controller;
            this.config['external-ui'] = uiPath;
            this.config['external-ui-name'] = uiName;
            this.config['external-ui-url'] = uiUrl;
            this.config['secret'] = secret;
        }

        appendMultiPortListeners(this.config, this.multiPortOptions);

        return dumpClashConfig(this.config, useMrs && !this.isStashClient());
    }
}
