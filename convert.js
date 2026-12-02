// ============================================================================
// Sub-Store Mihomo profile converter
// ----------------------------------------------------------------------------
// 功能：
//   0. 节点去重：按除 name 外的完整节点配置做稳定比较；重复时优先保留能识别
//      出地区的节点名；同名但配置不同的节点自动追加序号，避免 Mihomo 重名冲突。
//   1. 地区分组：识别国旗 emoji、中文/英文名称、城市/运营商别名和国家简写，
//      覆盖 ISO 3166-1 国家/地区；有节点才建立地区组。
//   2. 旗帜纠正：明确的文字或国家简写优先于现有旗帜；无旗节点自动补旗。
//   3. 策略组：AI、YouTube、Netflix、Telegram 等按偏好地区排序，其余地区兜底。
//   4. 规则：运行时只引用 zyxtoworld/rules 聚合 provider；上游规则由构建脚本拉取。
//   5. 下载：识别 0.x 倍率、低倍率、低流量标记，低倍率节点优先用于外网下载。
//   6. DNS：输出 fake-ip、加密上游、IPv6 和 geosite/Google 分流；TUN/strict-route
//      等客户端通用开关不由此脚本接管。
//
// Sub-Store 入口：
//   main(config) 处理 mihomoProfile 配置对象；operator(proxies) 处理节点数组，
//   也兼容带 $content/$file 的 mihomoProfile 文件包装对象。
// ============================================================================

// ===== 节点规范化工具 =====
  const invisibleStringChars = /[\u0000-\u001F\u007F\u0080-\u009F\u200B-\u200D\u2060\uFEFF]/g;
  function sanitizeString(value, key = '') {
    let sanitized = value.replace(invisibleStringChars, '');
    if (key === 'short-id') {
      const candidates = sanitized.match(/[0-9a-fA-F]{1,16}/g) || [];
      return candidates.sort((a, b) => b.length - a.length)[0] || '';
    }
    if (/-service-name$/.test(key)) {
      sanitized = sanitized
        .replace(/^["']+|["']+$/g, '')
        .replace(/^[!@&*#{}\[\],>|%@`]+/, '')
        .trim();
    }
    return sanitized;
  }
  function cloneValue(value, key = '') {
    if (typeof value === 'string') return sanitizeString(value, key);
    if (Array.isArray(value)) return value.map(item => cloneValue(item, key));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([childKey, item]) => [childKey, cloneValue(item, childKey)]));
    }
    return value;
  }
  function stableStringify(value) {
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
  }
  function proxyDedupKey(proxy) {
    const normalized = {};
    for (const key of Object.keys(proxy || {}).sort()) {
      if (key === 'name') continue;
      normalized[key] = proxy[key];
    }
    return stableStringify(normalized);
  }
  function dedupeProxies(list, rankProxy) {
    const entries = new Map();
    for (let index = 0; index < list.length; index++) {
      const proxy = list[index];
      if (!proxy || typeof proxy !== 'object') continue;
      const key = proxyDedupKey(proxy);
      const score = rankProxy ? rankProxy(proxy) : 0;
      const current = entries.get(key);
      if (!current) {
        entries.set(key, { proxy, firstIndex: index, score });
        continue;
      }
      if (score > current.score) {
        current.proxy = proxy;
        current.score = score;
      }
    }
    return [...entries.values()]
      .sort((a, b) => a.firstIndex - b.firstIndex)
      .map(entry => entry.proxy);
  }
  function ensureUniqueProxyNames(list) {
    const used = new Map();
    for (const proxy of list) {
      let baseName = String(proxy.name || '')
        // Remove invisible/control characters that can change YAML tokenization.
        .replace(/[\u0000-\u001F\u007F\u0080-\u009F\u200B-\u200D\u2060\uFEFF]/g, '')
        .trim() || '未命名节点';
      // A name beginning with a YAML indicator must not be emitted as a plain scalar.
      if (/^(?:[-?:](?:\s|$)|[!&*#{}\[\],>|%@`])/.test(baseName)) {
        baseName = `节点 ${baseName}`;
      }
      const count = used.get(baseName) || 0;
      used.set(baseName, count + 1);
      if (count === 0) {
        proxy.name = baseName;
        continue;
      }
      let nextName;
      let suffix = count + 1;
      do {
        nextName = `${baseName} #${suffix}`;
        suffix += 1;
      } while (used.has(nextName));
      used.set(nextName, 1);
      proxy.name = nextName;
    }
  }
// ===== 地区识别目录 =====
  // ===== ISO 3166-1 国家/地区码 -> 中文名（全球 250 个）=====
  // 不在表内的代码：带国旗仍能建组，组名退化为 ISO 码，节点零遗漏。
  const ISO_CN = {
    AD:"安道尔", AE:"阿联酋", AF:"阿富汗", AG:"安提瓜和巴布达", AI:"安圭拉", AL:"阿尔巴尼亚", AM:"亚美尼亚", AO:"安哥拉",
    AQ:"南极洲", AR:"阿根廷", AS:"美属萨摩亚", AT:"奥地利", AU:"澳大利亚", AW:"阿鲁巴", AX:"奥兰群岛", AZ:"阿塞拜疆",
    BA:"波黑", BB:"巴巴多斯", BD:"孟加拉国", BE:"比利时", BF:"布基纳法索", BG:"保加利亚", BH:"巴林", BI:"布隆迪",
    BJ:"贝宁", BL:"圣巴泰勒米", BM:"百慕大", BN:"文莱", BO:"玻利维亚", BQ:"博奈尔", BR:"巴西", BS:"巴哈马",
    BT:"不丹", BV:"布韦岛", BW:"博茨瓦纳", BY:"白俄罗斯", BZ:"伯利兹", CA:"加拿大", CC:"科科斯群岛", CD:"刚果(金)",
    CF:"中非", CG:"刚果(布)", CH:"瑞士", CI:"科特迪瓦", CK:"库克群岛", CL:"智利", CM:"喀麦隆", CN:"中国大陆",
    CO:"哥伦比亚", CR:"哥斯达黎加", CU:"古巴", CV:"佛得角", CW:"库拉索", CX:"圣诞岛", CY:"塞浦路斯", CZ:"捷克",
    DE:"德国", DJ:"吉布提", DK:"丹麦", DM:"多米尼克", DO:"多米尼加", DZ:"阿尔及利亚", EC:"厄瓜多尔", EE:"爱沙尼亚",
    EG:"埃及", EH:"西撒哈拉", ER:"厄立特里亚", ES:"西班牙", ET:"埃塞俄比亚", FI:"芬兰", FJ:"斐济", FK:"福克兰群岛",
    FM:"密克罗尼西亚", FO:"法罗群岛", FR:"法国", GA:"加蓬", GB:"英国", GD:"格林纳达", GE:"格鲁吉亚", GF:"法属圭亚那",
    GG:"根西", GH:"加纳", GI:"直布罗陀", GL:"格陵兰", GM:"冈比亚", GN:"几内亚", GP:"瓜德罗普", GQ:"赤道几内亚",
    GR:"希腊", GS:"南乔治亚", GT:"危地马拉", GU:"关岛", GW:"几内亚比绍", GY:"圭亚那", HK:"香港", HM:"赫德岛",
    HN:"洪都拉斯", HR:"克罗地亚", HT:"海地", HU:"匈牙利", ID:"印尼", IE:"爱尔兰", IL:"以色列", IM:"马恩岛",
    IN:"印度", IO:"英属印度洋领地", IQ:"伊拉克", IR:"伊朗", IS:"冰岛", IT:"意大利", JE:"泽西", JM:"牙买加",
    JO:"约旦", JP:"日本", KE:"肯尼亚", KG:"吉尔吉斯斯坦", KH:"柬埔寨", KI:"基里巴斯", KM:"科摩罗", KN:"圣基茨和尼维斯",
    KP:"朝鲜", KR:"韩国", KW:"科威特", KY:"开曼群岛", KZ:"哈萨克斯坦", LA:"老挝", LB:"黎巴嫩", LC:"圣卢西亚",
    LI:"列支敦士登", LK:"斯里兰卡", LR:"利比里亚", LS:"莱索托", LT:"立陶宛", LU:"卢森堡", LV:"拉脱维亚", LY:"利比亚",
    MA:"摩洛哥", MC:"摩纳哥", MD:"摩尔多瓦", ME:"黑山", MF:"法属圣马丁", MG:"马达加斯加", MH:"马绍尔群岛", MK:"北马其顿",
    ML:"马里", MM:"缅甸", MN:"蒙古", MO:"澳门", MP:"北马里亚纳群岛", MQ:"马提尼克", MR:"毛里塔尼亚", MS:"蒙特塞拉特",
    MT:"马耳他", MU:"毛里求斯", MV:"马尔代夫", MW:"马拉维", MX:"墨西哥", MY:"马来西亚", MZ:"莫桑比克", NA:"纳米比亚",
    NC:"新喀里多尼亚", NE:"尼日尔", NF:"诺福克岛", NG:"尼日利亚", NI:"尼加拉瓜", NL:"荷兰", NO:"挪威", NP:"尼泊尔",
    NR:"瑙鲁", NU:"纽埃", NZ:"新西兰", OM:"阿曼", PA:"巴拿马", PE:"秘鲁", PF:"法属波利尼西亚", PG:"巴布亚新几内亚",
    PH:"菲律宾", PK:"巴基斯坦", PL:"波兰", PM:"圣皮埃尔和密克隆", PN:"皮特凯恩群岛", PR:"波多黎各", PS:"巴勒斯坦", PT:"葡萄牙",
    PW:"帕劳", PY:"巴拉圭", QA:"卡塔尔", RE:"留尼汪", RO:"罗马尼亚", RS:"塞尔维亚", RU:"俄罗斯", RW:"卢旺达",
    SA:"沙特阿拉伯", SB:"所罗门群岛", SC:"塞舌尔", SD:"苏丹", SE:"瑞典", SG:"新加坡", SH:"圣赫勒拿", SI:"斯洛文尼亚",
    SJ:"斯瓦尔巴", SK:"斯洛伐克", SL:"塞拉利昂", SM:"圣马力诺", SN:"塞内加尔", SO:"索马里", SR:"苏里南", SS:"南苏丹",
    ST:"圣多美和普林西比", SV:"萨尔瓦多", SX:"荷属圣马丁", SY:"叙利亚", SZ:"斯威士兰", TC:"特克斯和凯科斯群岛", TD:"乍得", TF:"法属南方领地",
    TG:"多哥", TH:"泰国", TJ:"塔吉克斯坦", TK:"托克劳", TL:"东帝汶", TM:"土库曼斯坦", TN:"突尼斯", TO:"汤加",
    TR:"土耳其", TT:"特立尼达和多巴哥", TV:"图瓦卢", TW:"台湾", TZ:"坦桑尼亚", UA:"乌克兰", UG:"乌干达", UM:"美国本土外小岛屿",
    US:"美国", UY:"乌拉圭", UZ:"乌兹别克斯坦", VA:"梵蒂冈", VC:"圣文森特和格林纳丁斯", VE:"委内瑞拉", VG:"英属维尔京群岛", VI:"美属维尔京群岛",
    VN:"越南", VU:"瓦努阿图", WF:"瓦利斯和富图纳", WS:"萨摩亚", XK:"科索沃", YE:"也门", YT:"马约特", ZA:"南非",
    ZM:"赞比亚", ZW:"津巴布韦",
  };

  // ISO 码 -> 国旗 emoji（程序生成）
  function flagFromIso(iso) {
    if (!/^[A-Z]{2}$/.test(iso)) return '';
    return String.fromCodePoint(...[...iso].map(c => 0x1F1E6 + c.charCodeAt(0) - 65));
  }
  // 地区组显示名：表内用中文名，表外退化为 ISO 码，统一带国旗
  function regionLabel(iso) {
    return `${flagFromIso(iso)} ${ISO_CN[iso] || iso}`;
  }
  // 文字关键词 -> ISO。中文名从 ISO_CN 自动生成（覆盖 250 国），再并入城市/英文/繁体别名。
  // 按关键词长度降序匹配，避免子串截胡（如"印度尼西亚"先于"印度"命中）。
  const EXTRA_ALIAS = [
    ['中国|中國|China|Mainland|大陆|大陸', 'CN'],
    ['台灣|Taiwan', 'TW'], ['澳門|Macao|Macau', 'MO'],
    ['HongKong|Hong Kong', 'HK'], ['狮城|Singapore', 'SG'],
    ['东京|大阪|Japan|Tokyo|Osaka', 'JP'], ['首尔|韓國|Korea|Seoul', 'KR'],
    ['新泽西|New Jersey|美國|United States|America|圣何塞|硅谷|洛杉矶|San Jose|Los Angeles|凤凰城|鳳凰城|Phoenix|Arizona', 'US'],
    ['英國|伦敦|United Kingdom|Britain|London', 'GB'],
    ['德國|法兰克福|Germany|Frankfurt', 'DE'], ['法國|巴黎|France|Paris', 'FR'],
    ['Canada', 'CA'], ['澳洲|悉尼|Australia|Sydney', 'AU'],
    ['孟买|India|Mumbai', 'IN'], ['迪拜|Dubai|UAE', 'AE'],
    ['苏黎世|Switzerland|Zurich', 'CH'], ['莫斯科|Russia|Moscow', 'RU'],
    ['吉隆坡|Malaysia', 'MY'], ['雅加达|Indonesia|Jakarta', 'ID'],
    ['Turkey', 'TR'], ['Vietnam', 'VN'], ['Thailand', 'TH'], ['Philippines', 'PH'],
    ['Netherlands', 'NL'], ['Sweden', 'SE'], ['Norway', 'NO'], ['Finland', 'FI'],
    ['Poland', 'PL'], ['Spain', 'ES'], ['Italy', 'IT'], ['Brazil', 'BR'],
    ['Argentina', 'AR'], ['Mexico', 'MX'], ['New Zealand', 'NZ'],
    ['South Africa', 'ZA'], ['Ireland', 'IE'], ['Saudi', 'SA'], ['Israel', 'IL'],
  ];
  const KEYWORD_TO_ISO = (() => {
    const list = [];
    for (const iso in ISO_CN) list.push([ISO_CN[iso].toLowerCase(), iso]); // 250 国中文名
    for (const [kw, iso] of EXTRA_ALIAS) for (const k of kw.split('|')) list.push([k.toLowerCase(), iso]);
    return list.sort((a, b) => b[0].length - a[0].length);       // 长名优先，防截胡
  })();
  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  const KEYWORD_MATCHERS = KEYWORD_TO_ISO.map(([kw, code]) => ({
    code,
    keyword: kw,
    boundary: /^[a-z0-9 ]+$/i.test(kw) ? new RegExp(`(?<![a-z])${escapeRegExp(kw)}(?![a-z])`, 'i') : null,
  }));
  function providerPattern(names) {
    const alternatives = names.map(escapeRegExp).join('|');
    return new RegExp(`(^|[^A-Za-z0-9])(?:${alternatives})(?=$|[^A-Za-z0-9])`, 'i');
  }

  // 运营商/线路名 -> ISO。仅收录高置信别名，跨国品牌/普通词不强行映射。
  const PROVIDER_ALIAS = [
    [['AT&T', 'AT＆T', 'ATT', 'Verizon', 'Comcast', 'Cox Communications', 'Charter Communications'], 'US'],
    [['NTT', 'NTTPC', 'KDDI', 'SoftBank', 'Softbank', 'Docomo', 'IIJ', 'So-net', 'BBTEC'], 'JP'],
    [['SKB', 'SK Broadband', 'SKT', 'KT', 'Korea Telecom', 'LG U+', 'LGU+', 'LG Dacom', 'LGDACOM'], 'KR'],
    [['PCCW', 'HKT', 'HKBN', 'HGC', 'CMHK', 'SmarTone', 'WTT'], 'HK'],
    [['HiNet', 'Chunghwa', 'CHT', 'Taiwan Mobile', 'TWM', 'FarEasTone', 'FET'], 'TW'],
    [['Singtel', 'StarHub', 'M1', 'MyRepublic SG'], 'SG'],
    [['British Telecom', 'BT Broadband', 'Virgin Media UK', 'TalkTalk', 'Sky Broadband'], 'GB'],
    [['Deutsche Telekom'], 'DE'],
    [['Free SAS', 'Free Telecom', 'Bouygues Telecom', 'SFR'], 'FR'],
    [['KPN', 'Ziggo'], 'NL'],
    [['Bell Canada', 'Rogers', 'Telus', 'Shaw Communications'], 'CA'],
    [['Telstra', 'Optus', 'Aussie Broadband', 'TPG Telecom', 'iiNet'], 'AU'],
    [['Spark NZ', 'One NZ', '2degrees'], 'NZ'],
    [['Jio', 'BSNL', 'ACT Fibernet'], 'IN'],
    [['Viettel', 'VNPT', 'FPT Telecom', 'Mobifone', 'Vinaphone'], 'VN'],
    [['AIS', 'TrueOnline', 'TrueMove', '3BB', 'CAT Telecom', 'TOT'], 'TH'],
    [['Telekom Malaysia', 'TM Net', 'Maxis', 'Time Fibre', 'Celcom'], 'MY'],
    [['Telkom Indonesia', 'Telkomsel', 'Biznet', 'Indosat', 'XL Axiata', 'First Media'], 'ID'],
    [['PLDT', 'Globe Telecom', 'Converge ICT', 'Smart Communications'], 'PH'],
    [['Telmex', 'Telcel', 'Totalplay', 'Axtel', 'Izzi'], 'MX'],
    [['Telecom Argentina', 'Fibertel', 'Personal Argentina'], 'AR'],
    [['VTR', 'Entel Chile', 'GTD'], 'CL'],
    [['Turk Telekom', 'Turkcell', 'Superonline'], 'TR'],
    [['Rostelecom', 'MegaFon'], 'RU'],
    [['Kyivstar', 'Ukrtelecom', 'Lifecell'], 'UA'],
    [['Orange Polska', 'Netia'], 'PL'],
    [['Fastweb', 'WindTre'], 'IT'],
    [['Jazztel', 'MasMovil'], 'ES'],
    [['Swisscom', 'Salt Mobile'], 'CH'],
    [['Bahnhof'], 'SE'],
    [['Altibox', 'NextGenTel'], 'NO'],
    [['Elisa Finland', 'DNA Finland'], 'FI'],
    [['YouSee', 'Stofa'], 'DK'],
    [['Eir', 'Virgin Media Ireland'], 'IE'],
    [['Bezeq', 'Partner Israel', 'Cellcom Israel'], 'IL'],
    [['Etisalat UAE', 'Emirates Integrated Telecommunications'], 'AE'],
    [['Saudi Telecom', 'Mobily', 'Zain KSA'], 'SA'],
    [['Telkom SA', 'Vodacom South Africa'], 'ZA'],
    [['Telecom Egypt'], 'EG'],
    [['RCS RDS', 'Digi Romania'], 'RO'],
    [['O2 Czech', 'CETIN'], 'CZ'],
    [['OTE', 'Cosmote'], 'GR'],
    [['PTCL', 'Jazz Pakistan', 'Zong'], 'PK'],
    [['Grameenphone', 'Banglalink'], 'BD'],
    [['Ncell', 'Nepal Telecom'], 'NP'],
    [['Dialog Axiata', 'SLT Mobitel'], 'LK'],
    [['Kazakhtelecom', 'Kcell'], 'KZ'],
    [['Uzbektelecom', 'Ucell'], 'UZ'],
    [['China Telecom', 'China Unicom', 'China Mobile', 'CMCC', 'CERNET'], 'CN'],
  ].map(([names, iso]) => [providerPattern(names), iso]);
  // 两字母 ISO 简写（独立成词，避免匹配单词/拼音内部）
  const ABBR_SET = new Set([
    'HK','TW','MO','JP','SG','US','KR','GB','UK','DE','FR','CA','AU','IN','AE',
    'CH','RU','MY','ID','TR','VN','TH','PH','NL','SE','NO','FI','PL','ES','IT',
    'BR','AR','MX','NZ','ZA','IE','SA','IL','CN',
  ]);
  const ABBR_ALIAS = { UK: 'GB' };
  // 小写歧义码：同时是英文常用词，小写时不识别（大写仍识别）
  const LOWER_BLOCK = new Set([
    'IN','IT','NO','MY','ID','DE','ES','TH','PH','CA','AU','RU','AR','SA','IE','IL','TR','NZ','SE','FI',
  ]);
  function isoFromAbbr(name) {
    const text = String(name || '');
    let m = text.match(/(?<![A-Za-z])[A-Z]{2}(?![A-Za-z])/g);     // 大写优先
    if (m) for (const c of m) { if (ABBR_SET.has(c)) return ABBR_ALIAS[c] || c; }
    m = text.match(/(?<![A-Za-z])[A-Za-z]{2}(?![A-Za-z])/g);      // 含小写，排除歧义码
    if (m) for (const t of m) {
      const c = t.toUpperCase();
      if (ABBR_SET.has(c) && !LOWER_BLOCK.has(c)) return ABBR_ALIAS[c] || c;
    }
    return null;
  }

  // 大区（无具体国家时）
  const MACRO_REGIONS = [
    [/亚洲|亞洲|Asia/i, '🌏 亚洲'],
    [/欧洲|歐洲|Europe/i, '🌍 欧洲'],
    [/美洲|Americas/i, '🌎 美洲'],
  ];
// ===== 运行时策略与 provider 目录 =====
  const DIRECT = 'DIRECT';
  const UNKNOWN_REGION_LABEL = '❓ 未识别地区';
  const REJECT = 'REJECT';
  const POLICY = {
    manual: '🚀 手动切换',
    auto: '♻️ 自动选择',
    fallback: '⚠️ 故障转移',
    ruleDownload: '📦 规则下载',
    lowRateDownload: '📥 低倍率下载',
    ai: '🤖 AI服务',
    openai: '🧠 OpenAI',
    claude: '🧠 Claude',
    crypto: '💰 加密货币',
    bilibili: '📺 哔哩哔哩国际',
    games: '🎮 游戏平台',
    tiktok: '🎵 TikTok',
    media: '🎬 国际媒体',
    social: '🌐 社交平台',
    dev: '🛠️ 开发服务',
    cloud: '☁️ 云服务',
    finance: '💳 海外金融',
    shopping: '🛍️ 海外购物',
    apple: '🍎 苹果服务',
    telegram: '📲 Telegram',
    youtube: '🎥 YouTube',
    google: '🔍 谷歌服务',
    github: '🐙 GitHub',
    microsoft: 'Ⓜ️ 微软服务',
    onedrive: '☁️ OneDrive',
    twitter: '🐦 Twitter',
    spotify: '🎵 Spotify',
    netflix: '🎥 Netflix',
    disney: '🐭 Disney+',
    speedtest: '📡 Speedtest',
    leak: '🐟 漏网之鱼'
  };
  const remoteRuleProvider = (url, path, behavior = 'classical', format = 'yaml') => ({
    type: 'http',
    behavior,
    format,
    url,
    path,
    interval: 172800,
    proxy: POLICY.ruleDownload
  });

  // MRS 只支持 domain/ipcidr；无法表达的 DOMAIN-KEYWORD、PROCESS-* 等规则保留为 classical YAML。
  const ruleProviderParts = {
    private: ['domain', 'ipcidr'],
    privacy: ['domain', 'classical'],
    cn: ['domain'],
    geolocation: ['domain'],
    github: ['domain'],
    speedtest: ['domain'],
    ai: ['domain', 'classical'],
    openai: ['domain', 'ipcidr', 'classical'],
    claude: ['domain'],
    crypto: ['domain', 'classical'],
    biliintl: ['domain'],
    direct: ['domain', 'ipcidr', 'classical'],
    // Keep synchronized with fixedMrsPartitions.ads.domain in build-rules.mjs.
    ads: ['domain', 'domain-2', 'ipcidr', 'classical'],
    download: ['domain', 'classical'],
    google: ['domain', 'ipcidr', 'classical'],
    apple: ['domain', 'ipcidr', 'classical'],
    microsoft: ['domain', 'classical'],
    onedrive: ['domain', 'classical'],
    games: ['domain', 'ipcidr', 'classical'],
    youtube: ['domain', 'ipcidr', 'classical'],
    telegram: ['domain', 'ipcidr', 'classical'],
    twitter: ['domain', 'classical'],
    spotify: ['domain', 'ipcidr', 'classical'],
    netflix: ['domain', 'classical'],
    disney: ['domain'],
    tiktok: ['domain'],
    media: ['domain', 'ipcidr', 'classical'],
    social: ['domain', 'ipcidr', 'classical'],
    dev: ['domain'],
    cloud: ['domain', 'ipcidr'],
    finance: ['domain'],
    shopping: ['domain'],
    'proxy-extra': ['domain', 'ipcidr', 'classical']
  };
  const ruleProviderBaseUrl = 'https://raw.githubusercontent.com/zyxtoworld/rules/main/rules/mihomo';
  const isDomainPart = kind => kind === 'domain' || kind.startsWith('domain-');
  const isIpcidrPart = kind => kind === 'ipcidr' || kind.startsWith('ipcidr-');
  const providerPartSuffix = kind => {
    if (kind === 'domain') return '';
    if (isDomainPart(kind)) return `-${kind.slice('domain-'.length)}`;
    return `-${kind}`;
  };
  const providerName = (name, kind) => `${name}${providerPartSuffix(kind)}`;
  const providerFileName = (name, kind) =>
    `${providerName(name, kind)}.${kind === 'classical' ? 'yaml' : 'mrs'}`;
  const providerBehavior = kind => isDomainPart(kind) ? 'domain' : isIpcidrPart(kind) ? 'ipcidr' : 'classical';
  const providerFormat = kind => kind === 'classical' ? 'yaml' : 'mrs';
  const providerRuleSet = (name, policy) => ruleProviderParts[name]
    .map(kind => `RULE-SET,${providerName(name, kind)},${policy}`);
  const providerMatchSet = name => ruleProviderParts[name]
    .map(kind => `RULE-SET,${providerName(name, kind)}`);
  // Service policy groups are for foreign traffic only. Keep domestic
  // domains/IPs available to the later CN/DIRECT rules even when a broad or
  // mixed upstream source contains them.
  const foreignMatch = (match, policy) =>
    `AND,((${match}),(NOT,((RULE-SET,cn))),(NOT,((GEOIP,CN)))),${policy}`;
  const foreignProviderRuleSet = (name, policy) => ruleProviderParts[name]
    .map(kind => foreignMatch(`RULE-SET,${providerName(name, kind)}`, policy));
// ===== 规则构造 =====
function buildRules() {
  const proxyExtraMatchers = providerMatchSet('proxy-extra')
    .map(rule => `(${rule})`)
    .join(',');

  const rules = [
    // Reject WPAD auto-discovery before private-network rules can dial it DIRECT.
    'DOMAIN-REGEX,(?i)^wpad(\\.|$),REJECT',
    // 1. 私有地址先直连，避免被后续 GeoSite/IP 规则误判。
    ...providerRuleSet('private', DIRECT),
    // 2. 严格广告拦截：广告规则优先于所有服务、直连和代理规则。
    // This intentionally takes precedence over policy-group providers as well;
    // shared ad/telemetry hosts are rejected instead of routed to a service.
    ...providerRuleSet('ads', REJECT),
    // Known IP-check/WebRTC/HTTPDNS endpoints must override broad CN direct
    // lists; otherwise a domestic third party can observe the real address.
    ...providerRuleSet('privacy', POLICY.manual),

    // Domestic domain sources are handled by the generated CN provider before
    // foreign service providers. The foreign guards below also consult it.
    ...providerRuleSet('cn', DIRECT),

    // 3. 高优先级服务：全部来自自有 MRS/classical providers。
    ...foreignProviderRuleSet('openai', POLICY.openai),
    ...foreignProviderRuleSet('claude', POLICY.claude),
    ...foreignProviderRuleSet('ai', POLICY.ai),
    ...foreignProviderRuleSet('biliintl', POLICY.bilibili),

    // 4. 加密货币、Apple 和下载器：广告与国内域名已经在前面处理。
    ...foreignProviderRuleSet('crypto', POLICY.crypto),
    ...foreignProviderRuleSet('apple', POLICY.apple),
    ...foreignProviderRuleSet('download', POLICY.lowRateDownload),

    // 5. 策略组：专用功能优先，开发/社交/云/金融等分类补齐遗漏。
    ...foreignProviderRuleSet('youtube', POLICY.youtube),
    ...foreignProviderRuleSet('google', POLICY.google),
    ...foreignProviderRuleSet('github', POLICY.github),
    ...foreignProviderRuleSet('dev', POLICY.dev),
    ...foreignProviderRuleSet('telegram', POLICY.telegram),
    ...foreignProviderRuleSet('twitter', POLICY.twitter),
    ...foreignProviderRuleSet('social', POLICY.social),
    ...foreignProviderRuleSet('netflix', POLICY.netflix),
    ...foreignProviderRuleSet('spotify', POLICY.spotify),
    ...foreignProviderRuleSet('disney', POLICY.disney),
    // Microsoft-specific rules must precede the broader cloud bucket;
    // otherwise OneDrive and Microsoft endpoints are labeled as generic cloud.
    ...foreignProviderRuleSet('onedrive', POLICY.onedrive),
    ...foreignProviderRuleSet('microsoft', POLICY.microsoft),
    ...foreignProviderRuleSet('cloud', POLICY.cloud),
    ...foreignProviderRuleSet('finance', POLICY.finance),
    ...foreignProviderRuleSet('shopping', POLICY.shopping),
    ...foreignProviderRuleSet('tiktok', POLICY.tiktok),
    ...foreignProviderRuleSet('media', POLICY.media),
    ...foreignProviderRuleSet('speedtest', POLICY.speedtest),

    // Game providers are specific policy-group rules; keep them ahead of the
    // broad proxy supplement so game traffic reaches the Games group.
    ...foreignProviderRuleSet('games', POLICY.games),

    // Generic direct rules come after specific policy-group providers.
    ...providerRuleSet('direct', DIRECT),

    // 7. 自有代理补充集：排除 MetaCubeX 中国域名和中国 IP。
    `AND,((OR,(${proxyExtraMatchers})),(NOT,((RULE-SET,cn))),(NOT,((GEOIP,CN)))),${POLICY.manual}`,

    // 8. IP 与最终兜底。
    `GEOIP,CN,${DIRECT}`,
    `GEOIP,telegram,${POLICY.telegram},no-resolve`,
    `GEOIP,google,${POLICY.google},no-resolve`,
    `GEOIP,netflix,${POLICY.netflix},no-resolve`,
    `GEOIP,twitter,${POLICY.twitter},no-resolve`,
    `GEOIP,facebook,${POLICY.social},no-resolve`,
    ...foreignProviderRuleSet('geolocation', POLICY.manual),
    `MATCH,${POLICY.leak}`
  ];
  return rules;
}
// ===== 策略组构造 =====
function createProxyGroups({
  allProxyNames,
  autoCandidates,
  failoverCandidates,
  lowRateDownloadCandidates,
  allRegionGroups,
  regionMap,
  regionOrder,
  unknownRegionLabel,
  unknownRegionProxies,
}) {
  const unique = list => [...new Set(list.filter(Boolean))];
  function prefThenAll(prefIso) {
    const pref = prefIso.map(regionLabel).filter(l => regionMap[l]);
    const rest = allRegionGroups.filter(l => !pref.includes(l));
    return [...pref, ...rest];
  }

  const healthCheckUrl = 'https://www.gstatic.com/generate_204';
  const healthCheckInterval = 300;
  const proxyGroups = [];

  function addGroup(group) {
    proxyGroups.push({ ...group, proxies: unique(group.proxies) });
  }
  function addSelectGroup(name, proxies) {
    addGroup({ name, type: 'select', proxies });
  }
  function addHealthCheckGroup(name, type, proxies, extra) {
    addGroup({ name, type, url: healthCheckUrl, interval: healthCheckInterval, ...(extra || {}), proxies });
  }

  addSelectGroup(POLICY.manual, [POLICY.auto, POLICY.fallback, ...allProxyNames]);
  addHealthCheckGroup(POLICY.auto, 'url-test', autoCandidates, { tolerance: 50, lazy: false, hidden: false });
  addHealthCheckGroup(POLICY.fallback, 'fallback', failoverCandidates, { hidden: true });
  addHealthCheckGroup(POLICY.ruleDownload, 'fallback', [DIRECT, POLICY.fallback], { lazy: true, hidden: true });
  addHealthCheckGroup(POLICY.lowRateDownload, 'fallback', lowRateDownloadCandidates, { lazy: true });

  // 策略组（偏好地区靠前 + 全部地区兜底）
  const sharedFeatureOptions = unique([DIRECT, POLICY.manual, POLICY.auto, ...allRegionGroups]);
  const featureGroups = [
    [POLICY.ai, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB', 'DE', 'KR'])]],
    [POLICY.openai, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB'])]],
    [POLICY.claude, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB'])]],
    [POLICY.crypto, [POLICY.manual, POLICY.auto, ...allRegionGroups]],
    [POLICY.bilibili, [DIRECT, POLICY.manual, ...prefThenAll(['HK', 'TW'])]],
    [POLICY.games, [DIRECT, POLICY.manual, ...prefThenAll(['HK', 'JP', 'SG', 'US'])]],
    [POLICY.tiktok, [POLICY.manual, ...prefThenAll(['JP', 'US', 'SG', 'TW'])]],
    [POLICY.media, [POLICY.manual, ...prefThenAll(['HK', 'JP', 'SG', 'US', 'TW'])]],
    [POLICY.social, [POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'HK', 'TW'])]],
    [POLICY.dev, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB', 'DE', 'NL'])]],
    [POLICY.cloud, [DIRECT, POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'HK'])]],
    [POLICY.finance, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB', 'HK'])]],
    [POLICY.shopping, [POLICY.manual, POLICY.auto, ...prefThenAll(['US', 'JP', 'SG', 'GB', 'HK'])]],
    // Non-CN Apple traffic should prefer proxy for foreign Apple IDs; DIRECT
    // remains available as an explicit fallback. CN exceptions are matched earlier.
    [POLICY.apple, [POLICY.manual, POLICY.auto, DIRECT, ...prefThenAll(['US', 'JP'])]],
    [POLICY.telegram, [POLICY.manual, ...prefThenAll(['SG', 'HK', 'US', 'JP'])]],
    [POLICY.youtube, [POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'TW', 'HK'])]],
    [POLICY.google, [POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'HK'])]],
    [POLICY.github, [POLICY.manual, ...prefThenAll(['JP', 'SG', 'US', 'HK', 'TW'])]],
    [POLICY.microsoft, [DIRECT, POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'HK'])]],
    [POLICY.onedrive, [DIRECT, POLICY.manual, ...prefThenAll(['HK', 'JP', 'US'])]],
    [POLICY.twitter, [POLICY.manual, ...prefThenAll(['US', 'SG', 'JP', 'HK'])]],
    [POLICY.spotify, [...prefThenAll(['HK', 'TW', 'SG', 'JP', 'US']), POLICY.manual, DIRECT]],
    [POLICY.netflix, [POLICY.manual, ...prefThenAll(['SG', 'JP', 'US', 'HK', 'TW'])]],
    [POLICY.disney, [POLICY.manual, ...prefThenAll(['US', 'JP', 'SG', 'HK'])]],
    [POLICY.speedtest, [DIRECT, POLICY.manual, POLICY.auto, ...allRegionGroups]],
    [POLICY.leak, [POLICY.manual, DIRECT, POLICY.auto, POLICY.fallback, ...allRegionGroups, ...allProxyNames]],
  ];
  for (const [name, groupProxies] of featureGroups) {
    // The catch-all intentionally adds failover and individual nodes instead.
    const options = name === POLICY.leak
      ? groupProxies
      : [...groupProxies, ...sharedFeatureOptions];
    addSelectGroup(name, options);
  }

  // 地区分组（按订阅实际出现自动生成）
  for (const label of regionOrder) {
    addSelectGroup(label, regionMap[label]);
  }
  if (unknownRegionProxies.length) {
    addSelectGroup(unknownRegionLabel, unknownRegionProxies);
  }
  return proxyGroups;
}
// ===== 基础配置构造 =====
function createBaseConfig() {
  // ===== 基础配置 =====
  const config = {
    'geodata-mode': true,
    'geodata-loader': 'memconservative',
    'geosite-matcher': 'succinct',
    'ipv6': true,
    dns: {
      enable: true,
      ipv6: true,
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/16',
      'fake-ip-range6': '2001:2::0/64',
      'prefer-h3': false,
      'default-nameserver': ['tls://223.5.5.5', 'tls://1.1.1.1'],
      'nameserver-policy': {
        'geosite:cn,private,apple': [
          'https://doh.pub/dns-query',
          'https://dns.alidns.com/dns-query'
        ],
        'geosite:geolocation-!cn': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.google.com': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.googleapis.com': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.gstatic.com': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.googleusercontent.com': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.google.com.hk': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.youtube.com': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ],
        '+.recaptcha.net': [
          `https://dns.google/dns-query#${POLICY.google}`,
          `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
        ]
      },
      nameserver: [
        `https://dns.google/dns-query#${POLICY.google}`,
        `https://cloudflare-dns.com/dns-query#${POLICY.auto}`
      ],
      'proxy-server-nameserver': [
        'https://doh.pub/dns-query',
        'https://dns.alidns.com/dns-query'
      ],
      'direct-nameserver': [
        'https://doh.pub/dns-query',
        'https://dns.alidns.com/dns-query'
      ],
      'direct-nameserver-follow-policy': true,
      'respect-rules': false
    },
    'geox-url': {
      geoip: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat',
      geosite: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat',
      mmdb: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb',
      asn: 'https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb'
    },
    'rule-providers': Object.fromEntries(
      Object.entries(ruleProviderParts).flatMap(([name, parts]) => parts.map(kind => {
        const fileName = providerFileName(name, kind);
        return [
          providerName(name, kind),
          remoteRuleProvider(
            `${ruleProviderBaseUrl}/${fileName}`,
            `./rule-providers/${fileName}`,
            providerBehavior(kind),
            providerFormat(kind)
          )
        ];
      }))
    )
  };
  return config;
}
// ===== 地区识别器 =====
function createRegionDetector() {
  const regionCache = new Map();
  const isoCache = new Map();

  function flagPairIso(a, b) {
    if (a < 0x1F1E6 || a > 0x1F1FF || b < 0x1F1E6 || b > 0x1F1FF) return null;
    return String.fromCharCode(a - 0x1F1E6 + 65) + String.fromCharCode(b - 0x1F1E6 + 65);
  }

  function isoFromFlag(name) {
    const chars = Array.from(String(name || ''));
    for (let index = 0; index < chars.length - 1; index++) {
      const iso = flagPairIso(chars[index].codePointAt(0), chars[index + 1].codePointAt(0));
      if (iso) return iso;
    }
    return null;
  }

  function regionTargetText(name) {
    const parts = String(name || '').split(/\s*(?:->|=>|→|⇒|➡|➜|»|›)\s*/);
    return parts.length > 1 ? parts[parts.length - 1] : String(name || '');
  }

  function isoByText(name) {
    const target = regionTargetText(name);
    const lowerTarget = target.toLowerCase();
    let firstMatch = null;
    for (const { keyword, code, boundary } of KEYWORD_MATCHERS) {
      // English aliases need letter boundaries so names like "Indiana" do
      // not become India. Digits remain valid delimiters for names like Japan01.
      if (!(boundary ? boundary.test(lowerTarget) : lowerTarget.includes(keyword))) continue;
      if (!firstMatch) firstMatch = code;
      // Explicit Hong Kong, Macau, or Taiwan names outrank a broad China tag.
      if (
        (code === 'HK' || code === 'MO' || code === 'TW')
        && (firstMatch === code || firstMatch === 'CN')
      ) return code;
      if (firstMatch !== 'CN') return firstMatch;
    }
    if (firstMatch) return firstMatch;
    for (const [matcher, code] of PROVIDER_ALIAS) {
      if (matcher.test(target)) return code;
    }
    return null;
  }

  function isoOf(name) {
    const key = String(name || '');
    if (isoCache.has(key)) return isoCache.get(key);
    const target = regionTargetText(key);
    // Text wins; retain flag-first fallback for ranking and names without clear text.
    const iso = isoByText(key)
      || isoFromFlag(target)
      || isoFromFlag(key)
      || isoFromAbbr(target)
      || isoFromAbbr(key);
    isoCache.set(key, iso);
    return iso;
  }

  function detectRegion(name) {
    const key = String(name || '');
    if (regionCache.has(key)) return regionCache.get(key);
    const iso = isoOf(key);
    if (iso) {
      const label = regionLabel(iso);
      regionCache.set(key, label);
      return label;
    }
    for (const [matcher, label] of MACRO_REGIONS) {
      if (matcher.test(key)) {
        regionCache.set(key, label);
        return label;
      }
    }
    regionCache.set(key, null);
    return null;
  }

  function regionRank(name) {
    if (isoOf(name)) return 2;
    for (const [matcher] of MACRO_REGIONS) if (matcher.test(name)) return 1;
    return 0;
  }

  function leadingFlagIso(name) {
    const chars = Array.from(String(name || ''));
    if (chars.length < 2) return null;
    return flagPairIso(chars[0].codePointAt(0), chars[1].codePointAt(0));
  }

  function stripLeadingFlag(name) {
    const chars = Array.from(String(name || ''));
    return leadingFlagIso(name) ? chars.slice(2).join('') : String(name || '');
  }

  return {
    detectRegion,
    isoByText,
    isoFromAbbr,
    isoFromFlag,
    isoOf,
    leadingFlagIso,
    regionRank,
    regionTargetText,
    stripLeadingFlag,
  };
}
// ===== Sub-Store 入口 =====
function getYamlApi() {
  return typeof yaml === 'undefined' ? null : yaml;
}

function parseProfileContent(content) {
  if (typeof content !== 'string') return content;
  const yamlApi = getYamlApi();
  if (yamlApi && typeof yamlApi.safeLoad === 'function') return yamlApi.safeLoad(content) || {};
  if (yamlApi && typeof yamlApi.load === 'function') return yamlApi.load(content) || {};
  return JSON.parse(content);
}

function serializeProfileContent(content) {
  const yamlApi = getYamlApi();
  if (yamlApi && typeof yamlApi.safeDump === 'function') return yamlApi.safeDump(content);
  if (yamlApi && typeof yamlApi.dump === 'function') return yamlApi.dump(content);
  return JSON.stringify(content);
}

async function main(config) {
  const proxies = (config && Array.isArray(config.proxies)) ? config.proxies : [];
  return buildConfig(proxies);
}

// 节点数组入口；也直接处理带 $content/$file 的 mihomoProfile 文件包装对象。
function operator(proxies) {
  if (proxies && proxies.$content != null && proxies.$file) {
    const input = parseProfileContent(proxies.$content);
    const output = buildConfig(input && typeof input === 'object' ? input.proxies : []);
    return {
      ...proxies,
      $content: serializeProfileContent(output),
    };
  }
  if (proxies && !Array.isArray(proxies)) {
    if (Array.isArray(proxies.proxies)) return buildConfig(proxies.proxies);
    throw new Error('fallback to nodeFunc/main for non-array input');
  }
  return buildConfig(Array.isArray(proxies) ? proxies : []);
}

// ===== 节点规范化与策略组输入 =====
function normalizeProxies(input, detector) {
  const {
    detectRegion,
    isoByText,
    isoFromAbbr,
    isoFromFlag,
    leadingFlagIso,
    regionRank,
    regionTargetText,
    stripLeadingFlag,
  } = detector;
  // Sub-Store may reuse the input array across processors. Work on cloned
  // proxy objects so correction and conflict suffixes never mutate the input.
  const proxies = dedupeProxies(
    Array.isArray(input) ? input.map(cloneValue) : [],
    proxy => regionRank(proxy.name)
  );

  // Text and explicit abbreviations outrank a possibly incorrect leading flag.
  for (const proxy of proxies) {
    proxy.name = String(proxy.name || '未命名节点').trim() || '未命名节点';
    const target = regionTargetText(proxy.name);
    const textIso = isoByText(proxy.name);
    const targetIso = textIso || isoFromAbbr(target) || isoFromFlag(target);
    const leadingIso = leadingFlagIso(proxy.name);
    const flagIso = isoFromFlag(proxy.name);
    if (targetIso) {
      if (leadingIso !== targetIso) {
        proxy.name = `${flagFromIso(targetIso)}${stripLeadingFlag(proxy.name)}`;
      }
      continue;
    }
    if (flagIso) continue;
    const abbreviationIso = isoFromAbbr(target) || isoFromAbbr(proxy.name);
    if (abbreviationIso) {
      proxy.name = `${flagFromIso(abbreviationIso)}${proxy.name}`;
      continue;
    }
    for (const [matcher, label] of MACRO_REGIONS) {
      if (matcher.test(proxy.name)) {
        proxy.name = `${label.split(' ')[0]}${proxy.name}`;
        break;
      }
    }
  }

  // Mihomo reserves these names and treats policy-group names as references.
  const reservedProxyNames = new Set([
    DIRECT,
    REJECT,
    'PASS',
    'REJECT-DROP',
    'COMPATIBLE',
    'INCOMPATIBLE',
    ...Object.values(POLICY),
    UNKNOWN_REGION_LABEL,
  ]);
  for (const proxy of proxies) {
    const region = detectRegion(proxy.name);
    if (region && proxy.name === region) reservedProxyNames.add(region);
  }
  const existingProxyNames = new Set(proxies.map(proxy => proxy.name));
  for (const proxy of proxies) {
    if (!reservedProxyNames.has(proxy.name)) continue;
    const originalName = proxy.name;
    existingProxyNames.delete(originalName);
    let suffix = 1;
    let safeName = `${originalName} (节点)`;
    while (reservedProxyNames.has(safeName) || existingProxyNames.has(safeName)) {
      suffix += 1;
      safeName = `${originalName} (节点 ${suffix})`;
    }
    proxy.name = safeName;
    existingProxyNames.add(safeName);
  }
  ensureUniqueProxyNames(proxies);
  return proxies;
}

function collectRegionContext(proxies, detectRegion) {
  const regionMap = {};
  const regionOrder = [];
  const unknownRegionProxies = [];
  for (const proxy of proxies) {
    const region = detectRegion(proxy.name);
    if (!region) {
      unknownRegionProxies.push(proxy.name);
      continue;
    }
    if (!regionMap[region]) {
      regionMap[region] = [];
      regionOrder.push(region);
    }
    regionMap[region].push(proxy.name);
  }
  regionOrder.sort((a, b) => regionMap[b].length - regionMap[a].length);
  const allRegionGroups = unknownRegionProxies.length
    ? [...regionOrder, UNKNOWN_REGION_LABEL]
    : regionOrder.slice();
  return { allRegionGroups, regionMap, regionOrder, unknownRegionProxies };
}

function rateOfName(name) {
  const text = String(name || '').toLowerCase().replace(/[×＊✕]/g, 'x');
  const lowRateKeyword = /低倍|低倍率|省流|low[-_\s]*rate|low[-_\s]*traffic/.test(text);
  const suffixRate = text.match(/(?:^|[^0-9])([0-9]+(?:\.[0-9]+)?)\s*(?:x|倍|倍率)(?![0-9])/);
  const prefixRate = text.match(/(?:^|[^a-z0-9])(?:x|倍|倍率)\s*([0-9]+(?:\.[0-9]+)?)(?![0-9])/);
  const rate = Number((suffixRate && suffixRate[1]) || (prefixRate && prefixRate[1]));
  if (Number.isFinite(rate) && rate > 0) return rate;
  return lowRateKeyword ? 0.99 : Infinity;
}

function lowRateDownloadCandidates(proxies) {
  const lowRateProxyNames = proxies
    .map((proxy, index) => ({ name: proxy.name, rate: rateOfName(proxy.name), index }))
    .filter(proxy => proxy.rate < 1)
    .sort((a, b) => a.rate - b.rate || a.index - b.index)
    .map(proxy => proxy.name);
  return lowRateProxyNames.length
    ? [...lowRateProxyNames, POLICY.manual, POLICY.auto]
    : [POLICY.manual, POLICY.auto];
}

function prepareProxyContext(input) {
  const detector = createRegionDetector();
  const proxies = normalizeProxies(input, detector);
  const regions = collectRegionContext(proxies, detector.detectRegion);
  const allProxyNames = proxies.map(proxy => proxy.name);
  const autoCandidates = allProxyNames.length ? allProxyNames : [DIRECT];
  const failoverCandidates = allProxyNames.length ? allProxyNames : [DIRECT];
  const proxyGroups = createProxyGroups({
    allProxyNames,
    autoCandidates,
    failoverCandidates,
    lowRateDownloadCandidates: lowRateDownloadCandidates(proxies),
    ...regions,
    unknownRegionLabel: UNKNOWN_REGION_LABEL,
  });
  return { proxies, proxyGroups };
}
function buildConfig(proxies) {
  const config = createBaseConfig();
  const prepared = prepareProxyContext(proxies);
  config.proxies = prepared.proxies;
  config['proxy-groups'] = prepared.proxyGroups;
  config.rules = buildRules();
  return config;
}
