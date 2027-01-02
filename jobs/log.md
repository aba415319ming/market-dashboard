# 行情仪表盘判断记录

每一行是一个独立的 JSON 对象。文件名按最外层的 `t` 所在 **UTC 日** 划分，例如 `2026/2026-12-31.jsonl`。UTC 12 月 31 日这份文件覆盖日本时间 12 月 31 日 09:00 至次年 1 月 1 日 09:00 之前。日志按写入顺序追加，补录的早期判断可能排在后面。

## 每小时两题（第 5 版起）

每币每小时首次有效报价发出 4 小时和 24 小时两道题。缺报价不补造。由发题时中层给方向和概率，风险提醒和六步表不参与。换版后仍用旧题的价、时限和版本判完。

- `event=question`、`status=已发` 是原题。`id` 包含币种、UTC 小时序号和时限。`start` 是云端发题时间，`price` 是发题价，`priceTime` 是报价时间，`at` 是中层原判断时间，`hours` 是时限，`expires` 是截止时间。上下目标 `up/down` 离起价同样多，距离为起价乘中层 σ 再乘 √(时限小时数 ÷ 24)，取整到最小跳动。无信号时 `neutral=true`，按小时轮流选边，记五成。
- `event=answer` 沿用原题，`t` 是写入时刻。`end` 是首次命中的分钟起点、成交时间或到期时间。`side` 为 1 先上、−1 先下、0 顺序不明、空为未到。`outcome` 依次按对、错、未到、顺序不明记为 `right/wrong/miss/ambiguous`。`trade=true` 用实时成交暂记，`archived=true` 已归档核实。发题所在分钟不全时只认之后的成交与收盘。截止后的价格不用。同分钟双穿且开盘未越界时不猜先后。分钟线有缺口时只暂记亲见的币安成交，无法判定则待判。第 4 版旧题续判的 `hours=0`，不设截止时间。
- 以 `symbol/algorithmVersion/hours` 分组，每题编号只取一条答案，优先「已确认」，其次「暂」，没有则待判。只用对和错计算命中率，即对 ÷（对 + 错）。网页同时标出暂记数。无信号的轮选题也在总数中，不能据此认定有方向优势。
- `event=alert` 发出提醒，`reaction` 记 1、4、24 小时的涨跌。`id` 是提醒号，`kind` 是类型，破位 `side` 上破 1、下破 −1，`occurred` 是事件时间，`start/origin/priceTime` 是发出时间、起价及报价时间。`end/price` 是到期前最后完整分钟的收盘时间和收盘价，`change` 为收盘价除以起价减一。同币、同编号、同时限优先看已确认。

在 log 分支根目录用 Node 24 分别统计各时限。把第一行改为要核对的币种及版本。

```js
const [coin, generation] = ['BTC', 5]
const fs = require('node:fs')
const answers = new Map()
for (const path of fs.globSync('[0-9][0-9][0-9][0-9]/*.jsonl').sort()) {
  if (path < '2026/2026-03-01') continue
  for (const line of fs.readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line)
    if (r.symbol !== coin || r.algorithmVersion !== generation || !['question','answer'].includes(r.event)) continue
    const last = answers.get(r.id)
    if (!last || (r.event === 'answer' && last.status !== '已确认')) answers.set(r.id,r)
  }
}
for (const hours of [4,24]) {
  const rows = [...answers.values()].filter(r=>r.hours === hours)
  const n = key=>rows.filter(r=>(r.outcome ?? 'pending') === key).length
  const total = n('right')+n('wrong')
  console.log(hours, n('right'), n('wrong'), n('miss'), n('ambiguous'), n('pending'),
    total ? (100*n('right')/total).toFixed(2)+'%' : '还没有判完的')
}
```

两行依次为 4、24 小时。每行依次是时限、对、错、未到、顺序不明、待判、命中率。

## 早期方向胜率（第 1 至 4 版）

1. 先选币种 `symbol`、层级 `layer` 和算法代次 `algorithmVersion`。没有代次的老记录属于第 1 版。分别统计各代，避免把改规则前后的成绩混在一起。
2. 只取最外层已确认的 `result`。`status` 为「暂」的跳过，老记录省略状态表示已确认。不要重复计入 `alternate`，也不要按九行表的涨跌或作废次数打分。
3. 以原判断的 `result.t` 区分每一轮，按 `result.end` 从早到晚排。同一轮只计一次。`result.hit` 为 1 表示正确，为 0 表示错误，缺失或为 `null` 不计。最近 30 次取最后 30 个有效结果，不足 30 次按实际次数算。
4. 胜率等于正确次数除以有效次数。例如依次得到 1、0、空、1，成绩是 3 次中对 2 次，胜率 66.7%。第 4 版方向为 0 时不开新判断，已经锁定的目标继续判完。
5. 报出的概率用原判断的方向换算。偏上取 `probabilityUp`，偏下取 1 减 `probabilityUp`。胜率减去这些概率的均值就是校准偏差。网页将命中率的 [Wilson 95% 区间](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm) 两端都减去均值，近似估算偏差范围。样本相关时误差可能更大。

在 log 分支根目录用 Node 24 运行下面的例子，可以核对第 4 版 BTC 中层的实绩。改第一行的三个值可换币、层级和算法代次。

```js
const [coin, layer, generation] = ['BTC', '4h', 4]
const fs = require('node:fs')
const settled = new Map()
for (const path of fs.globSync('[0-9][0-9][0-9][0-9]/*.jsonl').sort()) {
  if (path < '2026/2026-03-01') continue
  for (const line of fs.readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    const row = JSON.parse(line)
    if (row.symbol !== coin || row.layer !== layer || (row.algorithmVersion ?? 1) !== generation) continue
    if ((row.status ?? '已确认') !== '已确认') continue
    const r = row.result
    if (r && (r.hit === 0 || r.hit === 1) && !settled.has(r.t)) settled.set(r.t, r)
  }
}
const all = [...settled.values()].sort((a, b) => a.end - b.end)
for (const sample of [all, all.slice(-30)]) {
  const n = sample.length
  const wins = sample.reduce((sum, r) => sum + r.hit, 0)
  if (!n) {
    console.log('还没有判完的')
    continue
  }
  const complete = sample.every(r => Math.abs(r.direction) === 1 && Number.isFinite(r.probabilityUp))
  const total = sample.reduce((sum, r) => sum + (r.direction > 0 ? r.probabilityUp : 1 - r.probabilityUp), 0)
  console.log([wins, n, (100 * wins / n).toFixed(2) + '%',
    complete ? (100 * total / n).toFixed(2) + '%' : '没取到',
    complete ? (100 * (wins - total) / n).toFixed(2) + ' 个百分点' : '没算'])
}
```

两行输出依次是全部、最近 30 次。每行依次给出正确次数、有效次数、胜率、平均报出的概率、偏差。

## 时间、价格与概率

- 所有时间戳均为从 1970 年 1 月 1 日 UTC 零点起的毫秒数。转为日本时间加 9 小时。日线按 UTC 零点收盘。
- 价格均为每币 USDT，成交额用 USDT，被迫成交金额用美元。概率、分位和涨跌幅是小数，0.02 表示 2%。`null` 表示无法计算或不适用，不能按 0 算。
- 小层 `1h`、中层 `4h`、大层 `1d` 分别使用 1 小时、4 小时和 1 天 K 线。时间估计的一个单位是六根 K 线，分别为 6 小时、1 天、6 天。

## 每行字段

| 字段 | 含义 |
| --- | --- |
| `t`、`symbol`、`layer` | 本条判断或快照时间、币种、层级 |
| `id`、`inputs` | 判断编号，各输入的采集时间（毫秒）。各层的判断编号与每小时发题编号分开 |
| `status`、`late` | 「暂」等待归档复核，「已确认」可用于判定结果。「迟到」表示事后补算 |
| `event` | `initial` 首次建立，`close` 本层收盘，`turn` 只切换涨跌段，`break` 冲破，`invalid` 原判断作废后重算，`refresh` 过期或补齐后重选价位，`tick` 更新报价或结算 |
| `algorithmVersion`、`version` | 前者是算法代次。后者是同代的判断方法，A 为中层加入多空人数，B 只看价格 |
| `bar`、`oiTime` | 本层最近一根已收盘 K 线的开始时间、持仓数据时间 |
| `price`、`direction`、`invalid` | 现价、方向（1 偏上，−1 偏下，0 不判方向）、作废价。作废价与涨跌段掉头价分开 |
| `probability` | 中层算法给所选方向的概率。早期判分目标为两倍 σ 的对数距离，第 5 版起小时题改用上文的等额距离 |
| `sigma`、`m`、`r` | 每单位对数波动率、标准化动量、多空人数比在最近 720 小时的分位 |
| `routes`、`miss` | 四项依次为先到上面再往上、先到上面又回头、先到下面又回头、先到下面再往下。另列 30 个单位内上下首档都没碰到的概率 |
| `lastBar` | K 线对象。`t` 为起点，`o/h/l/c` 为开、高、低、收，`v` 为成交额，`source` 为来源 |
| `source`、`sources` | 单一报价来源，或各输入的「来源、时间」数组。`price/bars/ratio/openInterest/funding/whales/loans/flows` 分别是价格、K 线、人数、币安持仓、费率、大户、借贷、流入流出。`okx/gate` 分别是 OKX 持仓、Gate 持仓。输入中的 `depth` 为盘口时间，第 6 版起分列 `depth_estimate`、`depth_gate`、`depth_okx` 和 `depth_whale` |
| `fingerprint`、`rules` | 完整规则指纹及差量行中的前 12 位 |
| `reasons`、`alternate` | `good` 和 `bad` 为支持、反对理由。中层的另一种判断放在 `alternate`，沿用主行算法代次 |
| `reason`、`missing` | 暂停判断的原因、漏采的快照说明。两者均不产生胜负 |
| `type`、`index` | 历史「借贷名单」记录。`first/last` 是首末区块号，均含端点，`since` 是起点时间，`Aave/Spark` 分别是各协议的借款名单 |

### 价位表和强平金额

`rows`、`table` 均按阶段顶、向上第三步、第二步、第一步、现价、向下第一步、第二步、第三步、阶段底排列。每行内部按下列顺序保存各列。

- `rows` 依次给出价位、区间远端、相对现价的涨跌幅、概率、预计用时、是否已碰到、定价依据。第 3 版起再加只看远近的概率、区间近端、换档记录（`time` 时刻、`from` 原价、`to` 新价）。六步按对面第一步为界，第 4 版起已碰到但未确认的档往后顺延。只看远近时令方向分值为零。
- `table` 是差量表，依次为涨跌幅、概率、预计用时。第 3 版起再加只看远近的概率、阶段中间价、近端、远端。六步价位沿用上次完整判断。
- 第 3 版起，阶段价位为中间价。涨段顶的概率是再创新高的机会，底为先掉头的机会，跌段对调。早期版本用区间近端作价位。
- `phase` 存涨跌段。方向 `side` 上涨为 1，下跌为 −1。`start` 是起点时间，`origin` 是起价，`extreme` 是到现在的最高或最低，`d` 是段初锁定的两倍波动，`turn` 是掉头价。`movement` 记录两档未换时概率突变的时刻 `time`，`repriced` 表示方向分值或波动也有变化。
- 第 1 版的两个数组在预计用时后都多一个时间上限。阶段顶、底当时记录用时的第 25 和第 75 百分位。第 2 版起只写中位用时。

`cells` 的六项依次对应向上第一至第三步、向下第一至第三步。每项依次是起算价、当时的 σ、选中小格编号、四格金额。由近到远编号 0 至 3，未按金额选格时编号为空。每格前三数 `estimate/whale/loan` 依次是币安合约估算、大户仓位、借贷清算的美元金额。第 5 版起再加 `okx/gate` 两家合约估算。第 4 版起分列选格，不相加，末尾追加选中类别、选价时刻和各列数据时间。缺数据时间的列不能用于判断金额。

### 一轮判断的结果

`result` 属于较早锁定的判断。即使中途改向或作废，旧目标仍要判完。当前行方向可能已变，算胜率必须使用结果里的方向与命中标记。

| 字段 | 含义 |
| --- | --- |
| `t`、`time`、`end` | 锁定目标时的分钟起点、原判断时刻、首次碰到目标的分钟起点 |
| `symbol`、`layer`、`price` | 原判断的币种、层级、基准价 |
| `direction`、`probabilityUp` | 原方向和先到上方目标的概率 |
| `up`、`down` | 固定的上方、下方目标价 |
| `side`、`hit` | 币安永续分钟线先到上方记 1，先到下方记 −1，同一分钟均碰到记 0。先到方向与原方向一致则命中记 1，反之记 0，判不出记空 |
| `loss` | 先到上方的预测概率与实际结果（上方 1、下方 0）之差的平方。判不出记空 |

第 5 版的发布记录以 `id` 识别同一币种同一次快照，`inputs` 列各项数据的毫秒时间。题目的 `inputs.signal` 和 `inputs.signalRatio` 分别记中层信号原始计算时间和实际采用的人数时间，乙版不使用人数。
