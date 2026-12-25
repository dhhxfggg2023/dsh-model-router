# dsh-model-router

> **本项目完全由 AI 生成。** 全部代码、测试和文档都由 AI 编码助手在用户的要求下写成，没有人工撰写实现。请按此前提对待它：依赖之前先自己审阅，并预期未审阅代码的常见问题。

一个 DeepSeek Harness（DSH）插件，决定 **用哪个模型跑、什么时候压缩上下文**，集中在设置页 **模型与上下文** 里。

| 区块 | 管什么 |
| --- | --- |
| 摘要模型 | 压缩时由谁写检查点，以及同一次压缩内的备用顺序 |
| 对话模型 | 陪你对话的模型，以及它中途停掉之后怎么办 |
| 压缩阈值 | DSH 什么时候开始压缩 |

## 为什么需要它

DSH 本身有模型选择器和压缩引擎，但日常使用里真正会遇到的问题，它两个都不直接回答：

- **「任务做到一半，模型额度用完了。」** 原版 DSH 会把这一轮停下，等你换模型再按「继续」。这个插件按你排好的顺序，替你做掉这一步。
- **「摘要用便宜模型就够，但不能卡死在一条链上。」** 摘要失败（报错、空响应、被截断）时，会在同一次压缩内换下一个模型继续。
- **「0.8 太晚／太早。」** 触发比例、预留余量、保留比例都可以改，并按引擎自己的规则校验。

## 安装

```powershell
# 在你的 DSH profile 目录下
pnpm add dsh-model-router
```

然后把组合包加进 profile 的 `package.json`：

```json
{"dsh": {"profile": {"bundles": ["dsh-model-router"]}}}
```

重启 DSH 后，设置页出现在 **设置 → 模型与上下文**。页面内用四个小标签页切换：摘要模型、对话模型、压缩阈值、活动记录；左侧设置导航里仍只有一个「模型与上下文」入口。

本地开发时改为链接检出目录（`pnpm add link:<路径>`），组合包名不变。

## 配置

```yaml
- id: model-router
  name: dsh-model-router
  config:
    routes:                      # 摘要链，按顺序
      - { provider: buddy, model: hy4flash-free }
      - { provider: minimax, model: MiniMax-M3.1-Flash }
    modelQueue:                  # 对话模型切换顺序
      - { provider: buddy, model: hy4.1-flash }
      - { provider: workbuddy, model: deepseek-v4.1-flash }
    thresholdRatio: 0.7          # 可选，省略则用 DSH 默认值
    headroomTokens: 32768        # 可选
    retainRatio: 0.1             # 可选，必须小于 thresholdRatio
```

每一项都可省略，每一项都是实时生效的——设置页改写它们不需要重启插件。

## 依赖它之前需要知道的行为

**换模型后的续跑不带任何插件编造的提示词。** 它就是 DSH 自己的空 `user/message`，来源类型是 `retry`——人按「继续」时 DSH 记录的就是这个形状。模型看到的是自己没做完的活，对话里显示的是紧凑的「已请求继续生成」那一行，而不是伪造的用户发言。

**切换发生在失败的那一轮收尾之后，不在轮内。** DSH 重试失败请求时，用的是这一步开始时捕获的模型，所以你轮内改模型会被静默忽略。插件写下持久的 `model/selection`，然后再开一轮。

**队列不会无限循环。** 中断的模型如果在队列里，就从它 **后面那一个** 开始（到末尾绕回第一个）；如果是你在队列外手动挑的模型，才从第一个开始。当前这轮连续失败里已经试过的模型会被跳过。一次干净的回合、你亲手发的消息、或者你手动换模型，都会结束这一轮连续失败，于是恢复的模型会在你预期的时刻重新可用。

**属于别人的失败不碰：** 用户取消、`CONTEXT_WINDOW_EXCEEDED`（压缩恢复）、`IMAGE_OFFLOAD_REQUIRED`，以及子智能体会话。

**阈值通过 `agentPresets.serviceFor()` 送达引擎**——这是在 preset 隔离域里读取服务的官方途径，而且只对暴露了 resolved 比例的引擎生效。换成别的压缩后端时它保留自己的策略，并打一条警告。

完整细节，包括具体校验规则和两个活动列表各显示什么：[docs/DETAIL.md](docs/DETAIL.md)。

## 开发

```powershell
node --test test/*.test.mjs        # 79 个测试，无需安装依赖
```

测试自己 stub 了 `@deepseek-ai/schemastery`、Cordis 和 React，所以用普通 Node 就能跑，不需要 DSH 检出。

## 许可证

MIT，见 [LICENSE](LICENSE)。
