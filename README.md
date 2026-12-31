## 这是什么
行情仪表盘是一页中文手机网页。查看 BTC 和 ETH 永续合约的三层方向、逐步价位和判断作废价。按日本时间显示，日线按 UTC 收盘。只读公开行情，买入价只存本机。

## 网址
[打开行情仪表盘](https://aba415319ming.github.io/market-dashboard/) · [最新快照](https://aba415319ming.github.io/market-dashboard/latest.md) · [数据分支](../../blob/data/latest.md) · [纯文本](https://raw.githubusercontent.com/aba415319ming/market-dashboard/data/latest.md)

## 数从哪来
[币安永续推送](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Connect)、[公开归档](https://github.com/binance/binance-public-data)、OKX 和 Gate 的衍生指标、Hyperliquid、Aave、Spark 及公开储备地址。来源、时刻和缺失范围见网页。K 线使用 [TradingView Lightweight Charts™](https://www.tradingview.com/) 5.4.0，详见 [Apache 2.0 与署名](site/vendor/LICENSE.txt)。

## 怎么算
[统一规则](site/rules.js)按最近 180 个收盘对数涨跌计算波动和动量，中层另比对人数分位。强平与借贷决定价位。方向比较上下等距两点，表内概率比较各自目标与对面第一步，限 30 个单位。历史拟合有偏差，未来结果没有保证。

## 坏了看哪里
先展开「来源和时间」，再看 [任务记录](../../actions)、[每日判断](../../tree/log) 和 [已发布快照](https://aba415319ming.github.io/market-dashboard/latest.json)。断网保留最后画面和原时间。运行及检查方式见 [AGENTS.md](AGENTS.md)。
