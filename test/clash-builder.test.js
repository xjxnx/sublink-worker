import { describe, it, expect } from 'vitest';
import yaml from 'js-yaml';
import { createTranslator } from '../src/i18n/index.js';
import { ClashConfigBuilder } from '../src/builders/ClashConfigBuilder.js';
import { sanitizeClashProxyGroups } from '../src/builders/helpers/clashConfigUtils.js';

// Create translator for tests
const t = createTranslator('zh-CN');

describe('Clash Builder Tests', () => {
  it('uses the default Clash ports, rule mode and sniffer settings', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const builder = new ClashConfigBuilder(input, 'minimal', [], null, 'zh-CN', 'test-agent');
    const config = yaml.load(await builder.build());

    expect(config['mixed-port']).toBe(7890);
    expect(config.mode).toBe('rule');
    expect(config).not.toHaveProperty('port');
    expect(config).not.toHaveProperty('socks-port');
    expect(config.sniffer).toStrictEqual({
      enable: true,
      'force-dns-mapping': true,
      'parse-pure-ip': true,
      'override-destination': true,
      sniff: {
        HTTP: { ports: [80, '8080-8880'] },
        TLS: { ports: [443, 8443] },
        QUIC: { ports: [443, 8443] }
      },
      'skip-domain': ['dlg.io.mi.com']
    });
  });

  it('compresses rule providers without changing their parsed values', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const customRules = [{ name: 'Custom', site: ['true'], ip: ['example'] }];
    const builder = new ClashConfigBuilder(input, 'comprehensive', customRules, null, 'en-US', 'mihomo/1.19.0');
    const output = await builder.build();
    const config = yaml.load(output);

    expect(output).toContain('rule-anchor:\n');
    expect(output).toContain('<<: *rule-domain');
    expect(output).toContain('<<: *rule-ipcidr');
    expect(output.match(/^ +interval: 86400$/gm)).toHaveLength(1);
    expect(config['rule-providers']).toStrictEqual(builder.config['rule-providers']);
    expect(config['rule-providers'].true).toMatchObject({ behavior: 'domain', path: './ruleset/true.mrs' });
    expect(config['rule-providers']['example-ip']).toMatchObject({ behavior: 'ipcidr', path: './ruleset/example-ip.mrs' });
  });

  it('preserves an existing rule-anchor key in the base config', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const baseConfig = { 'rule-anchor': { custom: { interval: 60 } } };
    const builder = new ClashConfigBuilder(input, 'minimal', [], baseConfig, 'en-US', 'mihomo/1.19.0');
    const config = yaml.load(await builder.build());

    expect(config['rule-anchor']).toStrictEqual(baseConfig['rule-anchor']);
    expect(config['rule-anchor-sublink'].common.interval).toBe(86400);
    expect(config['rule-providers']).toStrictEqual(builder.config['rule-providers']);
  });

  it.each([['Clash/1.18.0', 'yaml'], ['Stash/2.4.0', 'mrs']])(
    'keeps rule providers expanded for %s', async (userAgent, format) => {
      const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
      const builder = new ClashConfigBuilder(input, 'minimal', [], null, 'en-US', userAgent);
      const output = await builder.build();
      const config = yaml.load(output);

      expect(config).not.toHaveProperty('rule-anchor');
      expect(config['rule-providers'].private).toMatchObject({ type: 'http', format, behavior: 'domain', interval: 86400 });
    }
  );

  it('includes the DNS domain providers even when the corresponding routing rules are disabled', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const builder = new ClashConfigBuilder(input, ['Youtube'], [], null, 'zh-CN', 'mihomo/1.19.0');
    const config = yaml.load(await builder.build());
    const domesticDoh = ['https://223.5.5.5/dns-query', 'https://1.12.12.12/dns-query'];

    expect(config.dns).toStrictEqual({
      enable: true,
      ipv6: false,
      listen: '0.0.0.0:1053',
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/15',
      'use-hosts': false,
      'respect-rules': true,
      'default-nameserver': ['223.5.5.5', '119.29.29.29'],
      'proxy-server-nameserver': domesticDoh,
      'direct-nameserver': domesticDoh,
      nameserver: ['https://dns.cloudflare.com/dns-query', 'https://dns.google/dns-query'],
      'nameserver-policy': { 'rule-set:cn': domesticDoh },
      'fake-ip-filter': [
        'rule-set:private', 'rule-set:cn', '*.lan', '*.local', '*.localhost', '*.invalid', '*.test', '*.example',
        '*.localdomain', '*.home.arpa', '+.push.apple.com', 'swscan.apple.com', 'mesu.apple.com',
        '*.msftconnecttest.com', '*.msftncsi.com', '*.ipv6.microsoft.com', 'time.*.apple.com', 'time.*.com',
        'time.*.gov', 'time.*.edu.cn', '+.pool.ntp.org', 'ntp.*.com', 'ntp1.aliyun.com', 'ntp.tencent.com',
        'ntp.ntsc.ac.cn', '*.ntp.org.cn', 'stun.*.*', 'stun.*.*.*', 'teredo.*.*', 'teredo.*.*.*'
      ]
    });
    for (const name of ['cn', 'private']) {
      expect(config['rule-providers'][name]).toMatchObject({
        behavior: 'domain',
        format: 'mrs',
        path: `./ruleset/${name}.mrs`,
        url: expect.stringMatching(new RegExp(`/geosite/${name}\\.mrs$`))
      });
      expect(config.rules.some(rule => rule.startsWith(`RULE-SET,${name},`))).toBe(false);
    }
  });

  it('uses compatible default DNS fields for legacy Clash', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const builder = new ClashConfigBuilder(input, ['Youtube'], [], null, 'zh-CN', 'Clash/1.18.0');
    const config = yaml.load(await builder.build());

    for (const field of ['nameserver-policy', 'respect-rules', 'proxy-server-nameserver', 'direct-nameserver']) {
      expect(config.dns).not.toHaveProperty(field);
    }
    expect(config.dns['fake-ip-filter']).toContain('*.lan');
    expect(config.dns['fake-ip-filter'].some(pattern => pattern.startsWith('rule-set:'))).toBe(false);
    expect(config['rule-providers']).not.toHaveProperty('cn');
    expect(config['rule-providers']).not.toHaveProperty('private');
  });

  it('should clean up proxy-groups and remove non-existent proxies', async () => {
    const input = `
proxies:
  - name: Valid-SS
    type: ss
    server: example.com
    port: 443
    cipher: aes-128-gcm
    password: test
proxy-groups:
  - name: 自定义选择
    type: select
    proxies:
      - DIRECT
      - REJECT
      - Valid-SS
      - NotExist
    `;

    const builder = new ClashConfigBuilder(input, 'minimal', [], null, 'zh-CN', 'test-agent');
    const yamlText = await builder.build();
    const built = yaml.load(yamlText);

    const grp = (built['proxy-groups'] || []).find(g => g && g.name === '自定义选择');
    expect(grp).toBeDefined();

    const expected = ['DIRECT', 'REJECT', 'Valid-SS'];
    const actual = grp.proxies || [];

    expect(actual).toEqual(expected);
  });

  it('uses provider nodes through Node Select while defaulting the ad block group to REJECT', async () => {
    const input = `
proxy-providers:
  my-provider:
    type: http
    url: https://example.com/sub
    path: ./my.yaml
    interval: 3600

proxies:
  - name: local
    type: ss
    server: 127.0.0.1
    port: 1080
    cipher: aes-256-gcm
    password: test
`;

    const builder = new ClashConfigBuilder(input, ['Ad Block'], [], null, 'zh-CN', 'test-agent');
    const yamlText = await builder.build();
    const built = yaml.load(yamlText);

    const nodeSelect = (built['proxy-groups'] || []).find(g => g && g.name === '🚀 节点选择');
    expect(nodeSelect).toBeDefined();
    expect(nodeSelect.use).toContain('my-provider');

    const adBlockName = t('outboundNames.Ad Block');
    const adBlock = built['proxy-groups'].find(group => group.name === adBlockName);
    expect(adBlock).toStrictEqual({
      type: 'select',
      name: adBlockName,
      proxies: ['REJECT', 'DIRECT', nodeSelect.name]
    });
    expect(built.rules).toContain(`RULE-SET,category-ads-all,${adBlockName}`);
  });

  it('sanitizeClashProxyGroups should not remove provider node references when group uses providers', () => {
    const config = {
      proxies: [],
      'proxy-groups': [
        {
          name: 'Custom Group',
          type: 'select',
          use: ['my-provider'],
          proxies: ['node-from-provider']
        }
      ]
    };

    sanitizeClashProxyGroups(config);

    const grp = (config['proxy-groups'] || [])[0];
    expect(grp).toBeDefined();
    expect(grp.proxies).toContain('node-from-provider');
  });

  it.each([
    ['mihomo/1.19.0', 'mrs'],
    ['Clash/1.18.0', 'yaml']
  ])('prioritizes the private domain and IP rules for %s', async (userAgent, format) => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const customRules = [{ name: 'Custom', src_ip_cidr: '192.0.2.1/32' }];
    const builder = new ClashConfigBuilder(input, ['Ad Block', 'Private', 'Location:CN'], customRules, null, 'zh-CN', userAgent);
    const config = yaml.load(await builder.build());
    const privateName = t('outboundNames.Private');
    const privateRules = [
      `RULE-SET,private,${privateName}`,
      `RULE-SET,private-ip,${privateName},no-resolve`
    ];

    expect(config['rule-providers'].private).toEqual({
      type: 'http',
      format,
      behavior: 'domain',
      url: `https://gh-proxy.com/https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta/geo/geosite/private.${format}`,
      path: `./ruleset/private.${format}`,
      interval: 86400
    });
    expect(config['rule-providers']['private-ip']).toMatchObject({ format, behavior: 'ipcidr' });
    expect(config.rules.slice(0, 3)).toEqual([...privateRules, 'SRC-IP-CIDR,192.0.2.1/32,Custom']);
    expect(config.rules.slice(3)).not.toContain(privateRules[0]);
    expect(config.rules.slice(3)).not.toContain(privateRules[1]);
  });

  it.each([true, false])(
    'keeps custom rules first and groups cloud rules ahead of vendor rules with Microsoft selected: %s',
    async includeMicrosoft => {
      const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
      const selected = ['Private', 'Youtube', 'Apple', 'Cloud Services'];
      if (includeMicrosoft) selected.push('Microsoft');
      const customRules = [{ name: 'Custom', site: ['aws'] }];
      const builder = new ClashConfigBuilder(input, selected, customRules, null, 'zh-CN', 'test-agent');
      const config = yaml.load(await builder.build());

      const privateName = t('outboundNames.Private');
      const cloudName = t('outboundNames.Cloud Services');
      const chinaName = t('outboundNames.Location:CN');
      expect(config.rules).toEqual([
        `RULE-SET,private,${privateName}`,
        `RULE-SET,private-ip,${privateName},no-resolve`,
        'RULE-SET,aws,Custom',
        `RULE-SET,youtube,${t('outboundNames.Youtube')}`,
        `RULE-SET,aws,${cloudName}`,
        `RULE-SET,azure,${cloudName}`,
        `RULE-SET,digitalocean,${cloudName}`,
        `RULE-SET,heroku,${cloudName}`,
        `RULE-SET,dropbox,${cloudName}`,
        ...(includeMicrosoft ? [
          `RULE-SET,microsoft-cn,${chinaName}`,
          `RULE-SET,microsoft,${t('outboundNames.Microsoft')}`
        ] : []),
        `RULE-SET,apple-cn,${chinaName}`,
        `RULE-SET,apple,${t('outboundNames.Apple')}`,
        `MATCH,${t('outboundNames.Fall Back')}`
      ]);
    }
  );

  it.each([
    ['Gaming', 'mihomo/1.19.0', 'mrs'],
    ['Gaming:steam', 'Clash/1.18.0', 'yaml']
  ])('prioritizes Steam China and defaults %s to Node Select with a %s client', async (selected, userAgent, format) => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const config = yaml.load(await new ClashConfigBuilder(input, [selected], [], null, 'zh-CN', userAgent).build());
    const chinaName = t('outboundNames.Location:CN');
    expect(config['rule-providers']['steam-cn']).toStrictEqual({
      type: 'http',
      format,
      behavior: 'domain',
      url: `https://gh-proxy.com/https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta/geo/geosite/steam@cn.${format}`,
      path: `./ruleset/steam-cn.${format}`,
      interval: 86400
    });
    expect(config['proxy-groups'].find(group => group.name === chinaName)?.proxies[0]).toBe('DIRECT');
    const steamGroupName = t(`outboundNames.${selected}`);
    const steamGroup = config['proxy-groups'].find(group => group.name === steamGroupName);
    expect(steamGroup?.proxies[0]).toBe(t('outboundNames.Node Select'));
    const steamIndex = config.rules.indexOf(`RULE-SET,steam,${steamGroupName}`);
    expect(steamIndex).toBeGreaterThan(0);
    expect(config.rules[steamIndex - 1]).toBe(`RULE-SET,steam-cn,${chinaName}`);
  });

  it.each([true, false])(
    'places China rules by Non-China and MATCH when Non-China is selected: %s',
    async includeNonChina => {
      const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
      const selected = ['Location:CN', 'Telegram'];
      if (includeNonChina) selected.push('Non-China');
      const customRules = [{ name: 'Custom', ip_cidr: ['192.0.2.0/24'] }];
      const builder = new ClashConfigBuilder(input, selected, customRules, null, 'zh-CN', 'test-agent');
      const { rules } = yaml.load(await builder.build());
      const china = t('outboundNames.Location:CN');
      const telegram = t('outboundNames.Telegram');
      const chinaSite = `RULE-SET,cn,${china}`;
      expect(rules).toEqual([
        `RULE-SET,telegram,${telegram}`,
        chinaSite,
        ...(includeNonChina ? [`RULE-SET,geolocation-!cn,${t('outboundNames.Non-China')}`] : []),
        `RULE-SET,telegram-ip,${telegram},no-resolve`,
        'IP-CIDR,192.0.2.0/24,Custom,no-resolve',
        `RULE-SET,cn-ip,${china}`,
        `MATCH,${t('outboundNames.Fall Back')}`
      ]);
    }
  );

  it.each([['mihomo/1.19.0', 'mrs'], ['Clash/1.18.0', 'yaml']])(
    'emits all comprehensive rules in priority order for %s', async (userAgent, format) => {
      const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
      const builder = new ClashConfigBuilder(input, 'comprehensive', [], null, 'zh-CN', userAgent);
      const config = yaml.load(await builder.build());
      const expected = [
        ['Private', ['private', 'private-ip']],
        ['Ad Block', ['category-ads-all']],
        ['AI Services', ['category-ai-!cn']],
        ['Bilibili', ['bilibili']],
        ['Youtube', ['youtube']],
        ['Google', ['google']],
        ['Telegram', ['telegram']],
        ['Github', ['github', 'gitlab']],
        ['Social Media', ['facebook', 'instagram', 'twitter', 'tiktok', 'linkedin', 'line', 'whatsapp']],
        ['Streaming', ['netflix', 'hulu', 'disney', 'hbo', 'primevideo', 'bahamut', 'spotify']],
        ['Location:CN', ['steam-cn']],
        ['Gaming', ['steam', 'epicgames', 'ea', 'ubisoft', 'blizzard']],
        ['Education', ['coursera', 'edx', 'udemy', 'khanacademy', 'category-scholar-!cn']],
        ['Financial', ['paypal', 'visa', 'mastercard', 'stripe', 'wise']],
        ['Cryptocurrency', ['okx', 'binance', 'gateio', 'kraken']],
        ['Cloud Services', ['aws', 'azure', 'digitalocean', 'heroku', 'dropbox']],
        ['Location:CN', ['microsoft-cn']],
        ['Microsoft', ['microsoft']],
        ['Location:CN', ['apple-cn']],
        ['Apple', ['apple']],
        ['Location:CN', ['cn']],
        ['Non-China', ['geolocation-!cn']],
        ['Telegram', ['telegram-ip']],
        ['Google', ['google-ip']],
        ['Social Media', ['twitter-ip']],
        ['Streaming', ['netflix-ip']],
        ['Location:CN', ['cn-ip']]
      ];
      const expectedRules = expected.flatMap(([outbound, providers]) => providers.map(provider => {
        const noResolve = provider.endsWith('-ip') && provider !== 'cn-ip';
        expect(config['rule-providers'][provider]?.format).toBe(format);
        return `RULE-SET,${provider},${t(`outboundNames.${outbound}`)}${noResolve ? ',no-resolve' : ''}`;
      }));
      expect(config.rules).toEqual([...expectedRules, `MATCH,${t('outboundNames.Fall Back')}`]);
      expect(config['rule-providers']['microsoft-cn'].url).toContain(`/microsoft@cn.${format}`);
      expect(config['rule-providers']['apple-cn'].url).toContain(`/apple-cn.${format}`);
      expect(config['rule-providers'].primevideo.url).toContain(`/primevideo.${format}`);
      expect(config['rule-providers']).not.toHaveProperty('amazon');
      for (const [outbound, first] of [['Apple', t('outboundNames.Node Select')], ['Microsoft', t('outboundNames.Node Select')], ['Location:CN', 'DIRECT']]) {
        const group = config['proxy-groups'].find(item => item.name === t(`outboundNames.${outbound}`));
        expect(group?.proxies[0]).toBe(first);
      }
    }
  );

  it('filters the comprehensive rules and providers without reordering them', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const build = async selected => yaml.load(await new ClashConfigBuilder(input, selected, [], null, 'zh-CN', 'mihomo').build());
    const comprehensive = await build('comprehensive');
    const selection = ['Telegram', 'Cloud Services', 'Private', 'Location:CN', 'Youtube', 'Google'];
    const custom = await build(selection);
    const targets = new Set([...selection, 'Fall Back'].map(name => t(`outboundNames.${name}`)));
    const expectedRules = comprehensive.rules.filter(line => targets.has(line.split(',')[line.startsWith('MATCH,') ? 1 : 2]));
    const referencedProviders = new Set(expectedRules.filter(line => line.startsWith('RULE-SET,')).map(line => line.split(',')[1]));
    // Domestic exceptions share a group with CN, but belong to their respective vendor selections.
    for (const name of ['steam-cn', 'apple-cn', 'microsoft-cn']) referencedProviders.delete(name);

    expect(custom.rules).toEqual(expectedRules.filter(line => !/^RULE-SET,(steam|apple|microsoft)-cn,/.test(line)));
    expect(Object.entries(custom['rule-providers'])).toEqual(Object.entries(comprehensive['rule-providers'])
      .filter(([name]) => referencedProviders.has(name)));
    expect(custom['rule-anchor']).toEqual(comprehensive['rule-anchor']);
  });

  it('keeps a provider referenced by DNS without adding its routing rule', async () => {
    const input = 'ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#Test';
    const baseConfig = { dns: { 'nameserver-policy': { 'rule-set:cn,geolocation-!cn,github': 'https://dns.google/dns-query' } } };
    const builder = new ClashConfigBuilder(input, ['Youtube'], [], baseConfig, 'zh-CN', 'mihomo');
    const config = yaml.load(await builder.build());

    expect(Object.keys(config['rule-providers'])).toEqual(['cn', 'geolocation-!cn', 'github', 'youtube']);
    expect(config.rules).toEqual([
      `RULE-SET,youtube,${t('outboundNames.Youtube')}`,
      `MATCH,${t('outboundNames.Fall Back')}`
    ]);
    expect(Object.keys(config['rule-anchor'])).toEqual(['common', 'domain']);
  });

  it('should put DIRECT first in groups that default to a direct connection', async () => {
    const input = `
ss://YWVzLTEyOC1nY206dGVzdA@example.com:443#HK-Node-1
ss://YWVzLTEyOC1nY206dGVzdA@example.com:444#US-Node-1
    `;

    const directRules = ['Private', 'Location:CN', 'Bilibili'];
    const builder = new ClashConfigBuilder(input, [...directRules, 'Non-China'], [], null, 'zh-CN', 'test-agent');
    const yamlText = await builder.build();
    const built = yaml.load(yamlText);

    for (const rule of directRules) {
      const group = built['proxy-groups'].find(g => g.name === t(`outboundNames.${rule}`));
      expect(group?.proxies).toEqual([
        'DIRECT', t('outboundNames.Node Select'), 'HK-Node-1', 'US-Node-1', 'REJECT'
      ]);
    }

    // Other groups should NOT default to DIRECT
    const fallbackName = t('outboundNames.Fall Back');
    const fallbackGroup = (built['proxy-groups'] || []).find(g => g && g.name === fallbackName);
    expect(fallbackGroup).toBeDefined();
    expect(fallbackGroup.proxies[0]).not.toBe('DIRECT');
  });
});

describe('Clash SOCKS / HTTP selector ordering', () => {
  const proxies = [
    { name: 'Hong Kong | 01', type: 'trojan', server: 'hk1.example.com', port: 443, password: 'test' },
    { name: '50.3.64.253', type: 'socks5', server: '192.0.2.10', port: 1080 },
    { name: 'Singapore | 03', type: 'trojan', server: 'sg.example.com', port: 443, password: 'test' },
    { name: '38.248.238.99', type: 'http', server: '192.0.2.11', port: 8080 },
    { name: 'Hong Kong | 02', type: 'trojan', server: 'hk2.example.com', port: 443, password: 'test' }
  ];
  const originalNames = proxies.map(proxy => proxy.name);
  const preferredNames = ['50.3.64.253', '38.248.238.99', 'Hong Kong | 01', 'Singapore | 03', 'Hong Kong | 02'];

  it.each(['zh-CN', 'en-US', 'fa-IR', 'ru-RU'])('prioritizes nodes while preserving exempt groups in %s', async lang => {
    const translate = createTranslator(lang);
    const nodeName = translate('outboundNames.Node Select');
    const autoName = translate('outboundNames.Auto Select');
    const builder = new ClashConfigBuilder(yaml.dump({ proxies }), 'balanced', [{ name: 'Custom', site_rules: ['example'] }], null, lang, 'mihomo');
    const built = yaml.load(await builder.build());
    const group = key => built['proxy-groups'].find(group => group.name === translate(`outboundNames.${key}`));

    expect(group('Node Select').proxies).toEqual([autoName, ...preferredNames, 'DIRECT', 'REJECT']);
    expect(group('AI Services').proxies).toEqual([nodeName, ...preferredNames, 'DIRECT', 'REJECT']);
    expect(group('Custom').proxies).toEqual([nodeName, autoName, ...preferredNames, 'DIRECT', 'REJECT']);
    expect(group('Auto Select').proxies).toEqual(originalNames);
    for (const key of ['Private', 'Location:CN']) {
      expect(group(key).proxies).toEqual(['DIRECT', nodeName, ...originalNames, 'REJECT']);
    }
    for (const key of ['Github', 'Telegram', 'Fall Back']) {
      expect(group(key).proxies).toEqual([nodeName, ...originalNames, 'DIRECT', 'REJECT']);
    }
    expect(built.proxies.map(proxy => proxy.name)).toEqual(originalNames);
    expect(yaml.load(builder.formatConfig())).toEqual(built);
  });

  it('preserves group references and special actions in imported selectors', async () => {
    const input = yaml.dump({
      proxies,
      'proxy-groups': [{
        name: 'Imported', type: 'select',
        proxies: ['DIRECT', 'Hong Kong | 01', t('outboundNames.Auto Select'), 'Singapore | 03', '38.248.238.99', t('outboundNames.Node Select'), '50.3.64.253', 'Hong Kong | 02', 'REJECT']
      }]
    });
    const builder = new ClashConfigBuilder(input, 'balanced', [], null, 'zh-CN', 'mihomo');
    const built = yaml.load(await builder.build());
    expect(built['proxy-groups'].find(group => group.name === 'Imported').proxies).toEqual([
      'DIRECT', '38.248.238.99', t('outboundNames.Auto Select'), '50.3.64.253', 'Hong Kong | 01', t('outboundNames.Node Select'), 'Singapore | 03', 'Hong Kong | 02', 'REJECT'
    ]);
  });

  it('prioritizes nodes when auto select is disabled', async () => {
    const builder = new ClashConfigBuilder(yaml.dump({ proxies }), 'balanced', [], null, 'zh-CN', 'mihomo');
    builder.includeAutoSelect = false;
    const built = yaml.load(await builder.build());
    const group = key => built['proxy-groups'].find(group => group.name === t(`outboundNames.${key}`));
    expect(group('Auto Select')).toBeUndefined();
    expect(group('Node Select').proxies).toEqual([...preferredNames, 'DIRECT', 'REJECT']);
    expect(group('Telegram').proxies).toEqual([t('outboundNames.Node Select'), ...originalNames, 'DIRECT', 'REJECT']);
  });

  it('orders the manual selector without adding nodes to country-based selectors', async () => {
    const builder = new ClashConfigBuilder(yaml.dump({ proxies }), 'balanced', [], null, 'zh-CN', 'mihomo', true);
    const built = yaml.load(await builder.build());
    const group = key => built['proxy-groups'].find(group => group.name === t(`outboundNames.${key}`));
    expect(group('Manual Switch').proxies).toEqual(preferredNames);
    expect(group('Node Select').proxies).toEqual([
      t('outboundNames.Auto Select'), t('outboundNames.Manual Switch'), ...builder.countryGroupNames, 'DIRECT', 'REJECT'
    ]);
    expect(group('AI Services').proxies).toEqual([
      t('outboundNames.Node Select'), t('outboundNames.Auto Select'), t('outboundNames.Manual Switch'), ...builder.countryGroupNames, 'DIRECT', 'REJECT'
    ]);
    expect(group('Auto Select').proxies).toEqual(originalNames);
  });
});
