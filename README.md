# rules

为 Mihomo 兼容客户端整理的公共规则仓库。规则来源于多个活跃的 GitHub 规则项目，经过统一解析、去重和后缀最小化后生成；重复或只是二次聚合的仓库不直接重复接入。

## 使用方式

ClashMi、Clash Verge Rev、Nikki 等 Mihomo 客户端使用 `rules/mihomo/` 中的规则 provider。节点使用 SS、VMess、VLESS、Trojan、Hysteria 等哪一种协议，不影响规则文件；规则只决定请求进入哪个策略组，地区识别中港澳台等具体地区优先于泛化的「中国」标签。若订阅节点名与 `DIRECT`、`REJECT`、策略组或地区组重名，转换脚本只给冲突节点追加 ` (节点)` 后缀，避免 Mihomo 产生重复名称或自引用。

`convert.js` 会直接引用本仓库 GitHub Raw 中的规则文件；规则 provider 仍由隐藏的 `📦 规则下载` 组优先使用 `DIRECT` 下载：

```text
https://raw.githubusercontent.com/zyxtoworld/rules/main/rules/mihomo/ai.mrs
```

`convert.js` 不嵌入域名、IP 或进程名规则；这些条目全部由 MRS 或 classical YAML provider 生成。转换器只保留 provider 组合、动态 `GEOIP` 分类和最终兜底动作。

生成配置现在显式启用 DNS 防泄漏策略：fake-ip、IPv6 解析保留并由 TUN `strict-route: true` 接管；DoH 使用加密 HTTPS，但不优先 HTTP/3，避免 DNS 请求依赖代理 UDP。中国大陆和私有域名使用加密国内 DNS；非中国域名使用 Google DoH 经 `🔍 谷歌服务`、Cloudflare DoH 经 `♻️ 自动选择` 代理组，Google、YouTube 等域名也沿用这两条分开的解析路径。通用 WPAD 主机名（`wpad.*`）在私网直连规则前拒绝，以免客户端自动代理发现反复拨号；依赖 WPAD 的企业网络需自行移除此规则。规则 provider 下载使用隐藏的 `📦 规则下载` 组，优先 `DIRECT`，失败后才回退到 `⚠️ 故障转移`，避免首次启动时依赖尚未运行的代理组。代理节点域名使用独立的 `proxy-server-nameserver`，不回退到系统 DNS。这样既保留 IPv6，又避免 IPv6/自定义 DNS 绕过内核。
`♻️ 自动选择` 使用可见的 `url-test` 策略组，按 `https://www.gstatic.com/generate_204` 定期测试并自动选取低延迟节点；`📦 规则下载` 和 `⚠️ 故障转移` 仍保持隐藏，仅作为内部辅助组。

域名和 IP 规则优先使用 Mihomo 原生 MRS：

```yaml
type: http
behavior: domain # 或 ipcidr
format: mrs
```
构建时会把 `DOMAIN-SUFFIX,example.com` 转为 Mihomo domain provider 的 `+.example.com`，保留根域和全部子域；把 `DOMAIN,example.com` 转为 `full:example.com`，保持精确匹配，避免 MRS 只匹配子域或意外扩大范围。

MRS 不能表达的 `DOMAIN-KEYWORD`、`PROCESS-NAME`、`PROCESS-PATH` 等规则保留在体积很小的 `*-classical.yaml` provider 中。`ads` 固定拆成 `ads.mrs` 和 `ads-2.mrs`，构建脚本会在固定分片超出大小上限时失败，要求同步更新构建布局和 `convert.js`，避免生成未被订阅引用的分片。

## 目录

- `rules/mihomo/*.mrs`：Mihomo 原生 `domain` / `ipcidr` 二进制规则集。
- `rules/mihomo/*-classical.yaml`：无法用 MRS 表达的少量 classical 规则。
- `rules/manifest.json`：来源、分片、格式、行为、文件大小和规则数量；`groups` 是分片合计，`outputs` 是实际文件清单。
- `config/sources.json`：上游来源清单。
- `scripts/build-rules.mjs`：并发下载、解析（含 plain `cidr-list`）、去重、后缀最小化、MRS 转换和大文件分片脚本；构建记录来源摘要，并在全部产物完成后原子替换输出目录。
- `scripts/check-rules.mjs`：只读校验转换器、manifest 和生成产物的一致性，并检查单文件与总大小上限及隐私 provider 顺序。
- `scripts/rule-utils.mjs`：规则解析、归一化、全规则组去重和分类型逻辑。
- `scripts/rule-utils.test.mjs`：规则解析与去重 fixture 测试。
- `.github/workflows/build-rules.yml`：每周自动更新，也可以手动运行。

构建前会对来源响应做大小和 HTML 错误页检查；GitHub 原始地址和 jsDelivr 地址会依次尝试 `testingcf.jsdelivr.net`、`cdn.jsdelivr.net`，最后回源站。生成的 `manifest.json` 记录实际获取 URL、字节数和 SHA-256 摘要；`config/sources.json` 中提供 `sha256` 时，构建会强制校验。

构建需要官方 Mihomo 内核提供的 `convert-ruleset` 命令，不把内核提交到仓库。先设置 `MIHOMO_BIN`，再执行：

```powershell
$env:MIHOMO_BIN = 'C:\path\to\mihomo.exe'
node scripts/build-rules.mjs
```

构建会先在临时目录生成并校验全部产物，成功后再整体替换 `rules/mihomo/` 和 manifest；中途失败不会留下半套生成结果。

`npm run test` 运行规则解析和去重测试。`npm run check` 不需要 Mihomo 内核，不会重建文件，只校验 JavaScript 语法以及转换器、manifest 和已提交产物之间的引用、格式、字节数、体积（单文件 1.4 MB、总计 4 MB）和规则 provider 名称一致性。

去重覆盖每个规则组内的全部来源和全部支持类型（域名、CIDR、ASN、进程和关键词）；构建随后按 `convert.js` 的运行优先级，从低优先级 provider 删除完全相同的跨组规则。只做 exact dedup，不做父域或 CIDR 包含裁剪；`manifest` 同时记录跨组删除数量。生成的 provider 主要面向本仓库转换器，独立使用单个 provider 时应以来源清单为准。

CI 会固定下载并校验官方 Mihomo `v1.19.32` 转换器。构建脚本会校验每个 MRS 输出非空，并由 `npm run check` 检查生成产物契约。

## 规则策略

- `direct`：MetaCubeX 中国大陆集合、Loyalsoldier direct、RuleGo direct、ACL4SSR、NobyDa 和国内服务补充。
- `crypto`：合并 MetaCubeX、RuleGo 与 Web3 专项清单，覆盖已收录的中心化交易所、钱包、DEX、链浏览器、NFT、IPFS 和部分链基础设施；链上服务域名不断变化，不能视为所有 RPC、合约前端或新 DApp 的穷举清单。
- `download`：通用下载/CDN 规则以及 Nintendo Switch/2 的海外内容分发 CDN（包括 `*.hac.*.d4c.nintendo.net` 和 `*.*.*.d4c.srv.nintendo.net`）；规则组的 `NOT GEOIP,CN` 守卫会让中国大陆解析结果绕过 `📥 低倍率下载`，Nintendo 登录、商店和联机服务仍留在 `🎮 游戏平台`。
- `ads`：MetaCubeX、Loyalsoldier、anti-AD、AWAvenue、RuleGo 和 NobyDa 的广告/恶意/跟踪集合，统一去重并按父域名最小化；Sub-Store 规则顺序中广告拦截位于所有服务和直连规则之前，严格以 `REJECT` 优先。
- `privacy`：内置公网 IP 查询、WebRTC/STUN/TURN 和应用 HTTPDNS 端点；规则位于 `ads` 之后、`cn` 之前，统一走现有 `🚀 手动切换` 代理组而不另建隐私组，因此所有业务流量共享同一全局防泄漏出口；默认不阻断通用 STUN/TURN 端口，以保留实时音视频、联机游戏和 VoIP 可用性。动态 IP、未知端点、服务端到服务端请求和浏览器 WebRTC 本地候选仍需要应用侧控制。
- `proxy-extra`：Loyalsoldier、RuleGo 和 Rule-for-OCD 的代理补充；`convert.js` 仍负责排除中国域名和中国 IP。
- 除 `direct` 和 `ads` 外，服务策略组统一附加 `NOT RULE-SET,cn` 与 `NOT GEOIP,CN`；即使上游混合列表包含国内条目，也会交给前面的国内直连规则处理。
- `cloud`：只处理非中国大陆云服务域名/IP；AS20473 的聚合 CIDR 也归入这里，只表示 Vultr/云平台网络，不代表某个具体业务；阿里云盘、百度网盘、腾讯微云等国内网盘归入 `direct`。
- `ai`：除上游 AI 规则外，补充 RuleGo、SukkaW 和 Claude/Anthropic 服务域名，并统一走 `🤖 AI服务`。
- `apple`：除上游 Apple 规则外，合并 RuleGo、NobyDa、SukkaW、LM-Firefly、scomper 等规则，并补充 Siri/搜索与 Apple Intelligence/PCC 主机（`guzzoni`、`siri`、`smoot`、`dejavu`、`sequoia`、Apple Relay、`cp4.cloudflare.com`）；非中国大陆流量走 `🍎 苹果服务`，该组可选手动切换、自动选择、直连及地区组。
- `speedtest`：使用 MetaCubeX 的 `speedtest` 规则，并受服务规则的非中国流量守卫约束；策略组可独立选择直连、手动切换、自动选择或订阅中实际存在的地区组。
- `leak`（`🐟 漏网之鱼`）：最终 `MATCH` 兜底策略组可选手动切换、直连、自动选择、故障转移、订阅中实际存在的全部地区组和单个节点；首项仍为手动切换。
- 除低倍率下载、漏网之鱼及自动选择、手动切换、故障转移等专用组外，功能组共用 `DIRECT`、手动切换、自动选择和全部地区组；保留各组原有选项顺序与默认项。
- 服务文件按 AI、OpenAI、Claude、Google、Apple、Microsoft、OneDrive、Disney+、游戏、媒体、社交、开发、云服务、金融和购物等策略组拆分；保留通用 AI/媒体/云服务组作为未单独拆分服务的兜底。
- `IP-ASN` 不直接发布给客户端：OpenAI 来源过滤 `IP-ASN` 并保留明确的 IP-CIDR；AS20473 通过 `cidr-list` 转成 `cloud-ipcidr.mrs`，避免 ClashMi iOS 初始化 ASN 数据库。

上游项目的规则内容遵循各自项目的许可证和使用说明；本仓库只维护生成脚本、来源清单和聚合结果。

## 上游与许可证

- [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat)：GPL-3.0，提供 GeoSite 与服务域名数据。
- [blackmatrix7/ios_rule_script](https://github.com/blackmatrix7/ios_rule_script)：GPL-2.0，提供 Clash classical 服务规则。
- [Loyalsoldier/clash-rules](https://github.com/Loyalsoldier/clash-rules)：GPL-3.0，提供 direct、reject 和 proxy 基础集合。
- [v2fly/domain-list-community](https://github.com/v2fly/domain-list-community)：MIT，补充 Google DeepMind/Gemini、Apple、iCloud 和 iTunes 原始域名分类。
- [SukkaW/Surge](https://github.com/SukkaW/Surge)：AGPL-3.0，补充人工维护的 AI、Apple、Telegram 和流媒体规则。
- [TG-Twilight/AWAvenue-Ads-Rule](https://github.com/TG-Twilight/AWAvenue-Ads-Rule)：GPL-3.0，补充广告过滤域名。
- [ACL4SSR/ACL4SSR](https://github.com/ACL4SSR/ACL4SSR)：CC-BY-SA-4.0，补充部分游戏、媒体和国内直连域名规则。
- [LM-Firefly/Rules](https://github.com/LM-Firefly/Rules)：GPL-3.0，补充 Apple、游戏、全球媒体和 Microsoft 规则。
- [ConnersHua/RuleGo](https://github.com/ConnersHua/RuleGo)：补充 AI、Apple、Google、Microsoft、媒体、拒绝、代理和社交规则。
- [privacy-protection-tools/anti-AD](https://github.com/privacy-protection-tools/anti-AD)：补充广告域名集合。
- [NobyDa/Script](https://github.com/NobyDa/Script)：补充 Apple、广告、下载和 Bilibili 规则。
- [peiyingyao/Rule-for-OCD](https://github.com/peiyingyao/Rule-for-OCD)：补充开发、Google、Apple、媒体、社交和游戏规则。
- [scomper/surge-list](https://github.com/scomper/surge-list)：补充 Apple、广告、媒体、Telegram 和国内服务规则。
- [lyq2010/clash-ruleset](https://github.com/lyq2010/clash-ruleset)：仅接入 Claude、Binance、Mail 和 Docker 等公共服务增量；个人直连/代理列表不接入。
- [szkane/ClashRuleSet](https://github.com/szkane/ClashRuleSet)：MIT，补充 Web3 专项规则，涵盖交易所、钱包、DEX、链浏览器、NFT、IPFS 和多链生态域名。
- [reonokiy/sing-box-ruleset](https://github.com/reonokiy/sing-box-ruleset)：补充 sing-box JSON 格式的 Gemini、OpenAI、Anthropic、Apple、Microsoft 和广告规则。
- [Accademia/Additional_Rule_For_Clash](https://github.com/Accademia/Additional_Rule_For_Clash)：补充 Copilot、Grok、AppleAI、MicrosoftAPPs、网盘、Signal、Kwai、Parsec、RustDesk、WaybackMachine、Pornhub 和 MacAppUpgrade 规则。
- [ipverse/asn-ip](https://github.com/ipverse/asn-ip)：提供 AS20473 聚合 IPv4/IPv6 CIDR；仅作为云平台网络分类，不作为 OpenAI 专属地址证明。

本仓库的 `LICENSE` 仅覆盖本仓库脚本、元数据和编排内容；生成规则的具体条目仍遵循各上游项目的许可证和使用说明，完整来源与过滤选项记录在 `config/sources.json`。
