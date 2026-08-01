# B2 物理隔离：必须只能 Linux bwrap/gVisor 吗？

**状态：调研完毕，等川哥拍板。cc 不自己定。**

交接文档说 Mini 的 macOS native POC「不提供物理隔离证据、需另立 B2 走 Linux
netns/cgroup/gVisor」。川哥问的是：真的只有这一条路吗？

## 先把问题问对

不是「用什么替代 bwrap」，而是**「怎么在 Mac 上拿到一个 Linux 内核」**。

现有整套沙箱是 `lib/sandbox.mjs` 里的 bwrap 命令行（`--unshare-all` / 9 个
`--ro-bind` / `--clearenv` + 白名单 setenv / `--args FD` 喂凭据）。换成任何**别的
隔离机制**都意味着重写这一层，以及重写它周边所有已验证过的东西：审计 wrapper 的
ro-bind 覆盖、凭据不上命令行、快照白名单、L0/L1/L2 三层 skills 挂载。

而只要能拿到 Linux 内核，**这套代码一行不用改**。这个区别决定了下面的排序。

## 证据等级（每条都标了来源，没有一条来自训练数据印象）

| 结论 | 证据 |
|---|---|
| `sandbox-exec` 官方已弃用 | **已验证**·Mini 本机 `man sandbox-exec`：NAME 行写 `(DEPRECATED)`，DESCRIPTION 首句重申并建议改用 App Sandbox |
| Apple container 要 Apple silicon + macOS 26 | **已验证**·[apple/container](https://github.com/apple/container) README 原文，且明说不支持更旧的 macOS |
| Mini 满足上述前置 | **已验证**·实测 `sw_vers` = macOS 26.2 (25C56)，`machdep.cpu.brand_string` = Apple M4 |
| 每容器独立轻量 VM | **已验证**·[apple/containerization](https://github.com/apple/containerization) README：每个 Linux 容器跑在自己的轻量虚拟机里 |
| gVisor 不原生跑 macOS | **已验证**·[gVisor 安装文档](https://gvisor.dev/docs/user_guide/install/)：支持 x86_64/ARM64，要求 Linux 4.14.77+ |
| Lima 的 macOS 后端有 QEMU/VZ/Krunkit | **已验证**·[Lima 官方文档](https://lima-vm.io/docs/) |
| Colima 基于 Lima、MIT | **已验证**·[abiosoft/colima](https://github.com/abiosoft/colima) |
| OrbStack 个人免费 / 商业 $8 每人每月 | **已验证**·[OrbStack FAQ](https://docs.orbstack.dev/faq) |
| Virtualization.framework 的细节 | **未取到官方正文**·[developer.apple.com/documentation/virtualization](https://developer.apple.com/documentation/virtualization) 是 SPA，抓下来只有标题。下文凡涉及它的能力，一律引 Apple container / Containerization 仓库的表述，不引我自己的印象 |
| 现有 bwrap 的隔离面 | **已验证**·读 `lib/sandbox.mjs`：`--unshare-all` 但带 `--share-net` |

⚠️ **现有 bwrap 并没有网络隔离**。`--unshare-all` 之后又 `--share-net`（要出网调
xAI/飞书），所以现在的边界是**文件系统 + 进程 + 用户命名空间**，不含网络。
谈「对等」要以这个为基准，别把现在没有的东西算成要保住的东西。

## 六个方案

评分口径：「挡不挡得住带 shell 的 agent」指的是——agent 能执行任意 shell 命令，
它能不能读到宿主上别的租户的数据或 owner 的凭据。

### 1. macOS `sandbox-exec` / Seatbelt

- **隔离强度：弱，且不建议**。它是**策略沙箱**（按规则拦系统调用），不是内核边界；
  规则写漏一条就是一个洞，而 profile 语言没有官方文档。
- **对等性：差**。bwrap 的 mount namespace 能做到「那个路径在沙箱里根本不存在」；
  Seatbelt 只能做到「访问它会被拒绝」，路径与元数据仍可见。
- **可运维性：差**。官方 DEPRECATED（man page 实证），Apple 随时可以移除。
- **成本：0**，系统自带。
- **结论：不作为 B2 候选。** 弃用状态 + 策略式沙箱 + 需要重写整个 sandbox.mjs，
  三项叠加没有理由选它。

### 2. Apple `container`（+ Containerization 框架）

- **隔离强度：强**。每个容器一个独立轻量 VM（官方原文），跨容器是 **VM 边界**，
  比 Linux 共享内核的容器更硬。带 shell 的 agent 逃逸要打穿 hypervisor。
- **对等性：高**。容器里就是 Linux，**`lib/sandbox.mjs` 的 bwrap 可以原样跑在里面**；
  也可以直接用容器边界替代 bwrap 的一部分职责（二选一，不必同时）。
- **可运维性：中**。1.0.0 是 2026-06 才发布的，生态与踩坑积累都还年轻；
  Mini 当前一个都没装（实测 `container`/`docker`/`colima`/`lima`/`orb` 全未安装）。
  依赖 macOS 26——正好 Mini 是 26.2，但这也意味着**升级 macOS 会牵动隔离层**。
- **成本：0**（开源 + 系统框架），要花的是接入与验证的人时。
- **它是 macOS 上「原生且隔离最强」的答案。**

### 3. Lima（可选配 Colima）

- **隔离强度：强**。就是一台完整 Linux VM，VM 边界。
- **对等性：最高**。VM 里是标准 Linux，bwrap / netns / cgroup **全部可用**，
  现有代码零改造，dev198 上验证过的东西可以整套搬过来。
- **可运维性：好**。CNCF Incubating（2025-10），macOS 上可选 QEMU/VZ/Krunkit 后端。
- **成本：0**（Lima 开源；Colima MIT）。
- **如果目标是「把 dev198 那套原样搬到 Mac」，这条路最直**。

### 4. OrbStack

- **隔离强度：强**（同为 Linux VM）。
- **对等性：高**，同 Lima。
- **可运维性：最好**。商业产品，启动快、网络与文件共享打磨得好。
- **成本：⚠️ 商业使用要付费**，官方 FAQ 写的是 $8/user/mo，个人免费。
  H 平台是公司内部在用 → **按商业算**。
- **技术上可行，但为了一个能用免费方案解决的问题引入订阅，需要川哥判断值不值。**

### 5. gVisor

- **隔离强度：很强**（用户态内核，拦截系统调用面）。
- **但它在 Mac 上不成立**：官方要求 Linux 4.14.77+，**不原生跑 macOS**。
  在 Mac 上用 gVisor = 先起一台 Linux VM，再在里面跑 runsc ——
  也就是**方案 3/4 之上再叠一层**，而不是一个独立选项。
- **成本**：额外一层的性能与复杂度。
- **结论：只在「已经有 Linux 了、还想再加固一层」时才谈它**，不是「Mac 上怎么隔离」
  这个问题的答案。

### 6. 继续用 Linux 机器（dev198 现状）

- **隔离强度：现状即已验证**。bwrap 已在 10 个租户上跑了一个多月，越界测试有实证。
- **对等性：100%**（它就是基准本身）。
- **可运维性：最好**，没有新东西要学。
- **成本：0**。
- **代价**：Mini 这条 A/B 线的意义（Mac 侧执行面）就没了，且回到单点。

## 给川哥的三条路

**路线 A · Mini 上起 Linux VM，bwrap 原样搬过去**（Lima 或 Apple container 二选一）
> 现有 `lib/sandbox.mjs` 一行不改，dev198 上验过的越界测试可以整套复用。
> 隔离边界从「Linux 命名空间」升级为「VM + 命名空间」，比 dev198 现状**更强**。
> 代价是 Mini 上多一层 VM 的资源开销。
> **cc 倾向这条**：它把「B2 要做物理隔离」和「不重写已验证的代码」同时解决了。

**路线 B · 直接用 Apple container 的每容器一 VM，替掉 bwrap 一部分职责**
> macOS 原生、隔离最强、Apple 自己维护。
> 代价：1.0.0 才两个月，生态年轻；沙箱装配逻辑要按容器模型重做一遍，
> 而那一层的每一条约束（凭据不上命令行、审计 wrapper 的 ro-bind 覆盖、
> 快照白名单）都是踩出来的，重写就要重新踩一遍。

**路线 C · B2 不落在 Mac 上，仍用 Linux 机器**
> 承认「macOS 原生 POC 不提供物理隔离证据」这个结论，把 Mini 的定位收敛为
> **不承载需要物理隔离的租户**，B2 另找 Linux 机器。
> 零成本、零风险，代价是多站点执行面的想象空间缩小。

## 需要川哥拍的三件事

1. **B2 的隔离目标是什么级别**——是「挡住误操作与普通越界」（现有 bwrap 已达成），
   还是「假设 agent 主动攻击也要挡住」（那才需要 VM 边界）？这决定 A/B/C 的取舍。
2. **Mini 要不要承担这个角色**——它同时还是编排中枢和网关，多一层 VM 的资源占用要不要。
3. **OrbStack 那笔订阅要不要考虑**——技术上它最省心，但 Lima/Colima 免费且够用。

## 我没验的，说清楚

- **没有在 Mini 上实际安装任何一个方案**。④ 是调研题，且装 Apple container / Lima
  会改变 Mini 的环境状态，等拍板再动。
- **没有实测逃逸**。「VM 边界比命名空间硬」是架构层面的判断（官方文档 + 通行认知），
  本轮没有做过渗透验证。真要作为安全承诺对外说，得单独做一次。
- **Virtualization.framework 的官方正文没取到**（SPA），凡涉及它的能力都是引
  Apple container / Containerization 仓库的表述。
