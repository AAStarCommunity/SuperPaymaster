# aNode 运营 x402 Facilitator —— OP 主网计划(含 FangPay 接入)

> 状态:**计划**(2026-12-01)。本文只做盘点和规划,不改代码,不上链。
> 触发:FangPay 无 gas 收款第二阶段(SuperPaymaster#700)。
> 关联:#286(facilitator 迁入 aNode)、#237(x402 端到端)、
> YetAnotherAA-Validator#130(x402 模块)、aastar-sdk#39(SDK 签名对齐)。
> 引用的代码版本:SP `c933a070`(main)、rc.8 主网部署提交 `04fff6cd`,DVT `43bc777`(master),
> SDK `a4b20536`(main,`@aastar/x402` 0.46.0-rc.2)。

## 0. 结论

1. **Facilitator 服务由 aNode 运营。** 这件事已经落地:x402 facilitator 是 aNode(DVT 节点,
   YetAnotherAA-Validator)的可选模块(`X402_FACILITATOR_ENABLED`),测试网在
   `https://dvt{1,2,3}.aastar.io/x402` 上已跑通真实结算。SP 仓库里的
   `packages/x402-facilitator-node` 是被移植的参考实现,**不再作为运营服务**。
   #286 原计划的「新建 monorepo」没有执行,实际做法是作为模块并入 DVT 仓库,效果等价。
2. **合约随 rc.8 主网部署一起上链。** `X402Facilitator-1.0.0` 在 DeployLive Step 8。
   主网输入 `X402_OWNER=timelock`:owner 是部署时新建的 TimelockController,交接后延迟 48 小时
   (`TimelockHandoverBootstrap.sol` `updateDelay(172800)`),提案/执行角色归治理 Safe `0x51eD…E114`。
   手续费部署后默认为 0;改费率 = Safe 经 Timelock 提案,48 小时后执行。
3. **调用方向是 应用 → SDK → aNode**(DVT `docs/ROADMAP.md` 的单向依赖规则)。
   FangPay 这类应用用 `@aastar/x402` 的 `X402Client` / `FacilitatorClient` 访问 aNode,
   不自己拼 HTTP,也不自己签结算交易。
4. 上 OP 主网还缺的东西主要在链下:aNode 的主网实例、facilitator 运营方账户的角色和质押、
   手续费数值、社区的 xPNTs 授权、SDK 的主网条目和商户侧工具。见 §5 的分工表。

## 1. 现状盘点

### 1.1 aNode 是什么

aNode = AAStar 社区的节点服务,参考实现在 `YetAnotherAA-Validator`。一台节点上按模块运行:

| 模块 | 作用 | 密钥 |
|---|---|---|
| DVT 共签 | BLS 门限签名(`/signature/sign`) | BLS 私钥(KMS-TEE 托管) |
| KMS-TEE | 托管 BLS 私钥,i.MX93 板子 | TEE 内 |
| Price keeper | 刷新 SP 价格(`deploy/price-keeper/`) | keeper EOA |
| Committee / liveness keeper | 委员会和在线证明 | operator EOA |
| relay | 代提交 | relay EOA |
| **x402 facilitator** | `/x402/verify` `/x402/settle` `/x402/supported` | **专用** `X402_OPERATOR_PK` |

x402 模块不碰 BLS 核心,使用独立的 operator 私钥。目前 ECDSA 私钥都是 `.env` 明文,
迁入 KMS 的方案在 DVT `docs/KEEPER-KMS-SIGNING.md`(未实现)。

### 1.2 三层分别在哪

| 层 | 位置 | 状态 |
|---|---|---|
| 合约 `X402Facilitator` | SP `contracts/src/paymasters/superpaymaster/v3/X402Facilitator.sol` | Sepolia 已部署;OP 主网随 rc.8 部署 |
| 服务 | DVT `src/modules/x402-facilitator/`,文档 `docs/x402-facilitator.md` | 测试网运行中(dvt1–3) |
| 客户端 | SDK `packages/x402`(`X402Client`、`FacilitatorClient`、`createX402AuthHeaders`、`DEFAULT_X402_FACILITATORS`) | 只有 Sepolia 条目 |
| 一致性 | DVT `conformance/x402/fixtures.json`;SDK 在 `packages/x402/conformance/fixtures.json` 存一份逐字节相同的副本 | 已有 |

### 1.3 合约要点(只读核对过的)

- 两条结算路径(以下均为本合约,不是 SuperPaymaster):
  - USDC:`settleX402Payment(from,to,asset,amount,maxFee,validAfter,validBefore,salt,signature)`,
    调 token 的 `receiveWithAuthorization`(bytes 签名版本),链上 nonce =
    `keccak256(abi.encode(to,maxFee,salt))`。
  - xPNTs:`settleX402PaymentDirect(from,to,asset,amount,maxFee,validBefore,nonce,signature)`,
    付款人签 EIP-712 `X402PaymentAuthorization`,domain = `{name:"X402Facilitator",version:"1",chainId,verifyingContract=本合约}`。
- 调用者(msg.sender)必须持有 Registry `PAYMASTER_SUPER` 角色。
  Registry 不是 AccessControl,不能 grantRole。登记方式:运营方自己 `registerRole`
  (`ROLE_COMMUNITY` 要带 `CommunityRoleData` 的 roleData),或由已有 `ROLE_COMMUNITY` 的账户
  `safeMintForRole` 代为登记并代付。`PAYMASTER_SUPER` 前提是先有 `ROLE_COMMUNITY`。
  按当前 Registry 初始配置:`ROLE_COMMUNITY` 门票 30 GToken(无锁仓),`PAYMASTER_SUPER`
  锁仓 50 + 门票 5 GToken,退出锁 30 天;合计转出 85 GToken,其中 50 锁仓、35 是门票。
  测试网三个运营方由 `0xb560` 代付。
- 手续费 = `amount × feeBPS / 10000`。运营方覆盖值(`setOperatorFacilitatorFee`)非 0 时用它,
  为 0 时退回全局值(`setFacilitatorFeeBPS`),所以不能用覆盖值把某个运营方单独设成免费。上限 500 bps。**没有最低手续费**。
  手续费留在合约里记作 `facilitatorEarnings[operator][asset]`,运营方调
  `withdrawFacilitatorEarnings(asset)` 提走。商户收到 `amount − fee`。
- 防重放键 = `keccak256(abi.encode(asset, from, nonce))`:同一付款人、同一资产下一个 nonce 只能用一次。
  USDC 路径记的是派生 nonce,不是 salt。
- 事件 `X402PaymentSettled(from,to,asset,amount,fee,nonce)`;
  `settlementId = keccak256(abi.encode(from,to,asset,amount,nonce))`,可链下算。
- xPNTs 路径需要两层授权:
  1. 社区 `communityOwner` 调 `addApprovedFacilitator(<运营方 EOA>)` —— 批准的是**运营方地址**,
     不是合约地址;
  2. `X402Facilitator` 合约要在该 token 的 `autoApprovedSpenders` 里才能 `transferFrom`。
     **生产部署不做这一步**:DeployLive 在 `_production()` 时不调 `_wireFacilitator`
     (`DeployLive.s.sol:476-479`,只有非生产路径会接线);工厂给新 token 也只自动加 SP 和 AOA paymaster。
     所以主网上**每个**要支持 x402 的社区(包括 aPNTs)都要由 `communityOwner` 自己调
     `addAutoApprovedSpender(X402Facilitator)`,可再用 `setSpenderDailyCapFor` 设单独日限额。

### 1.4 OP 主网 USDC(2026-12-01 只读查询)

- 原生 USDC `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85`,`version()="2"`,
  实现合约含 `receiveWithAuthorization(…,bytes)`(选择器 `0x88b7ab63`)。
- **EIP-712 domain name 是 `"USD Coin"`,不是 `"USDC"`**(用 `DOMAIN_SEPARATOR()` 逐项比对确认)。
  SDK 从链上读 domain,没问题;aNode 在 `extra.name` 缺省时默认 `"USDC"`,
  所以不经过 SDK 自己拼请求的调用方会验签失败。
- EIP-7702 风险:FiatToken v2.2 的签名校验在签名者**有代码**时走 ERC-1271。
  已做 7702 委托的 EOA 有代码(`0xef0100…`),会去调委托合约的 `isValidSignature`,
  能不能过取决于委托实现。**必须实测**,见 §5。

## 2. FangPay 诉求对照(SuperPaymaster#700)

| # | 诉求 | 现状 | 计划 / 负责方 |
|---|---|---|---|
| 1 | 主网部署 X402Facilitator 及依赖 | 在 rc.8 DeployLive 内 | SP:广播 + 检查 PASS 后把地址写进 deployments 和 README |
| 2 | 主网手续费 | 默认 0,无最低费 | 作者定数值,Safe 执行;先实测一笔 settle 成本(§3.3) |
| 3 | 规范服务、谁来起、PAYMASTER_SUPER | 服务 = aNode x402 模块;主网实例未起 | DVT/aNode 起主网实例;运营方账户按 §3.2 注册 |
| 4 | 接口约定 | 已定:x402 v2 信封,`/x402/{verify,settle,supported}`,SDK 兼容 | 返回字段见 §4;`settlementId` 由 SDK 链下计算(SDK 诉求) |
| 5 | 订单号放 salt / nonce | 可行 | 注意事项见 §4.2 |
| 6 | xPNTs 授权流程和文档 | 函数都在,SDK `core` 也有封装;主网部署不自动接线 | 每个社区(含 aPNTs)按 §1.3 做两层授权;SDK 出检查函数和交易清单 |
| 7 | 7702 EOA 的 EIP-3009 | 未测,有风险 | FangPay 用自己要用的 7702 委托实现,在 OP 主网 fork 上测 |
| 8 | 不做 Permit2 | 一致:aNode 显式拒绝 permit2,SDK 只有 direct/eip-3009 两种 | 无 |

## 3. OP 主网运营方案

### 3.1 合约

随 rc.8 部署,无需单独部署。owner = Timelock(48 小时,Safe 控制),手续费、运营方覆盖费都是
Safe 经 Timelock 的提案,排期 48 小时后执行。
合约不可升级;要加最低手续费或更轻的运营方门槛,只能等下一版合约重新部署,本轮不做。

### 3.2 运营方账户

- 每个运行 x402 模块的 aNode 用**一个专用 EOA**,不复用 BLS 密钥、DVT guardian 运营方、
  部署者或 genesis 运营方(genesis 私钥在作者的 keystore 里,不能放到节点的 `.env`)。
- 每个运营方在主网要:
  1. `registerRole(ROLE_COMMUNITY)` + `registerRole(PAYMASTER_SUPER)`,按主网 Registry 的角色配置质押 GToken
     (数值部署后从链上读,不沿用测试网数字);
  2. 存少量 ETH 付 settle 的 gas;
  3. 被各 xPNTs 社区 `addApprovedFacilitator`(USDC 路径不需要)。
- 门槛和质押是经济决策:先起 1 个运营方够 FangPay 用;多节点以后再加。
  SDK 的 `DEFAULT_X402_FACILITATORS` 能列多个 URL,但 `FacilitatorClient` 只用一个 url,
  注释里说的负载均衡/故障切换没有实现(SDK 诉求 R6)。

### 3.3 手续费

- 成本 = 一次 settle 的 L2 执行费 + L1 数据费。OP 上执行费可忽略(2026-11-30 实测 chain 10
  24h base fee 中位数约 3111 wei,见 rc.8 fork 彩排记录),主要是 L1 数据费,随以太坊主网拥堵波动。
- 做法:主网上第一笔真实 settle 后从 receipt 取 `l1Fee + gasUsed × effectiveGasPrice`,
  用 `feeBPS ≥ 成本 / 最小订单金额 × 10000` 算保本线,再由作者定数值、Safe 执行。
- 合约没有最低费。小额订单覆盖不了成本时,有两个不改合约的办法:aNode 拒绝低于某金额的 settle,
  或者接受小额订单亏损。改合约加最低费留到下一版。

### 3.4 服务部署

- aNode 主网实例:`X402_CHAIN_ID=10`,`X402_FACILITATOR_CONTRACT=<主网地址>`,
  `X402_SUPPORTED_ASSETS=<主网 xPNTs>`,`X402_RPC_URL`,专用 `X402_OPERATOR_PK`,
  打开 `X402_AUTH_ENABLED`(HMAC)。注意一个实例只有一把 `X402_AUTH_SECRET`,所有接入方共用;
  要按接入方分密钥需要 aNode 改代码。打开但密钥为空时 `/settle` 全部 503。
- x402 模块一个进程只服务一条链,测试网和主网要分开实例(端口或域名分开)。由 DVT 侧决定。
- 运维:监控运营方 ETH 余额、`/x402/supported` 健康、结算失败率;
  事故时社区可以立刻 `removeApprovedFacilitator`;运营方定期 `withdrawFacilitatorEarnings`。

## 4. 给接入方(FangPay)的接口约定

### 4.1 调用方式

用 SDK,不直接拼 HTTP:

- 付款人一侧:`X402Client.createPayment({ settlement: 'eip-3009' | 'direct', maxFee, salt, … })`;
  SDK 会从链上读 token 的 EIP-712 domain,USDC 签 `ReceiveWithAuthorization`。
- 服务端:`FacilitatorClient({ url, createAuthHeaders })` 调 aNode:
  - `POST {url}/verify`、`POST {url}/settle`:请求体是 x402 v2 信封
    (`paymentPayload` + `paymentRequirements`,`extra` 里放 `settlement`/`maxFee`/`salt`/`name`/`version`);
  - 业务结果都是 HTTP 200 带判别字段(模块未开 503;HMAC 缺头/过期 401,不匹配 403):
    `/verify` → `{isValid, payer | invalidReason}`,
    `/settle` → `{success, transaction(=txHash), network, payer | errorReason}`;
  - `GET {url}/supported` → 结算方式、资产、`feeBPS`、合约地址、运营方地址;
  - 鉴权:`/settle` 带 `X-X402-Timestamp` + `X-X402-Auth`(HMAC-SHA256(secret, `${ts}.${rawBody}`)),
    SDK 有 `createX402AuthHeaders`。
- `settlementId` 不在 `/settle` 返回里,用 §1.3 的公式在链下算(SDK 诉求里请 SDK 提供)。

### 4.2 订单绑定

- USDC:订单号放进 `salt`。注意事件里的 `nonce` 是派生值 `keccak256(abi.encode(payTo,maxFee,salt))`,
  不是 salt 本身,反查时要重算或自己存 nonce→订单 的映射。
- xPNTs:订单号直接放 `nonce`,事件里原样出现。
- 同一付款人、同一资产下 nonce 一次性;同一订单重试要换新的 salt/nonce,否则 `NonceAlreadyUsed`。
  订单号不要直接当 salt,用「订单号 + 尝试序号」派生。

## 5. 各方分工

| 方 | 事项 |
|---|---|
| **SP(本仓库)** | rc.8 主网部署;部署后把 X402Facilitator、Registry、xPNTsFactory 主网地址写进 deployments 和 README;本文档维护 |
| **作者 / Safe** | 定主网手续费并执行;决定 facilitator 运营方的数量和质押来源;aPNTs 社区批准运营方 |
| **DVT / aNode** | 起 OP 主网 x402 实例(独立于测试网);运营方 EOA 注册和 gas;按接入方发 HMAC 密钥;监控 |
| **SDK** | 见 aastar-sdk 诉求 issue:主网条目、商户侧工具(订单绑定、settlementId、事件反查)、运营方就绪检查和上线交易清单(第三方社区可以经 SDK 准备好自己的 aNode facilitator,由各签名方签)、7702 测试支持 |
| **FangPay** | 走 SDK 接入;用自己的 7702 委托实现在 OP 主网 fork 上测 USDC `receiveWithAuthorization`;准备订单反查逻辑 |

## 6. 顺序

1. rc.8 主网广播 → 检查 PASS → setup → Safe 批次(SP 质押执行要等 48 小时)。
2. 读出主网地址,写进 deployments/README,SDK 发布 chain 10 条目。
3. 注册 facilitator 运营方(角色 + 质押 + gas);aPNTs 社区做两层授权;Safe 经 Timelock 提案手续费(48 小时后生效)。
4. aNode 起主网实例,小额真实 settle(USDC 和 aPNTs 各一笔),量成本,复核手续费。
5. FangPay 用 SDK 对接主网实例,小额联调后放量。

## 7. 待作者决定

1. 主网 facilitator 运营方几个、质押从哪来。
2. 主网 `facilitatorFeeBPS`(或给运营方单独设的费率),在第 4 步实测之后定。
3. 小额订单覆盖不了成本时:aNode 设最低金额,还是接受亏损。
4. 主网实例跑在哪些机器上(现有 dvt 节点再开一个实例,还是单独机器)。
