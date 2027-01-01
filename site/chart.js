import { createChart, CandlestickSeries, LineStyle, ColorType } from './vendor/lightweight-charts-5.4.0.mjs'
import {sourceTimes} from './engine.js'
import { H, jst, priceText } from './config.js'

// 在图表自身坐标系绘制，拖动、缩放、切换屏幕方向后仍贴着右轴。
// 同一像素区间的估算与实际分开合计、分开定标，不把两者相加。
function liquidationBars(series, market, colors) {
  const renderer = {
    draw(target) {
      target.useMediaCoordinateSpace(({context: ctx, mediaSize: {width,height}}) => {
        const now=Date.now(),real=market.extras?.liquidations
        const groups=[sourceTimes(market,now).estimate?market.points.filter(p=>p.kind==='estimate'):[],
          ...['gate','okx'].map(k=>now-real?.time<2*H?real?.value?.[k]?.points??[]:[])]
        const limit=Math.min(width*.24,66)
        for (const [i,points] of groups.entries()) {
          const bins = new Map()
          for (const pt of points) {
            const y=series.priceToCoordinate(pt.price)
            if (y===null || y<0 || y>height || !(pt.usd>0)) continue
            const key=Math.floor(y/12)
            const bin=bins.get(key)??{usd:0,net:0}
            bin.usd+=pt.usd
            bin.net+=pt.usd*pt.side
            bins.set(key,bin)
          }
          const max=Math.max(...Array.from(bins.values(),b=>b.usd))
          for (const [key,bin] of bins) {
            const w=Math.max(3,Math.round(limit*bin.usd/max))
            const y=key*12+4*i
            ctx.fillStyle=ctx.strokeStyle=bin.net>=0?colors.up:colors.down
            if (i) ctx.fillRect(width-w,y, w,3)
            else ctx.strokeRect(width-w+.5,y+.5,w-1,3)
          }
        }
      })
    }
  }
  const views=[{renderer:()=>renderer,zOrder:()=>'top'}]
  return {paneViews:()=>views}
}

export async function drawChart(container,market,decision) {
  const candles=market.bars?.[decision?.layer]??[]
  if (!candles.length||!decision?.ok) {
    container.textContent='数据不够，不下结论'
    return ()=>{}
  }
  const style=getComputedStyle(container)
  const colors={}
  function readColors() {
    for(const name of ['paper','up','down','soft','warn','accent'])
      colors[name]=style.getPropertyValue('--'+name).trim()
  }
  readColors()
  const daily=decision.layer==='1d'
  const fmt=stamp=>jst(stamp*1000)
  const chart=createChart(container,{
    autoSize:true,
    layout:{attributionLogo:false,fontSize:12,fontFamily:'system-ui, sans-serif',textColor:colors.soft,
      background:{type:ColorType.Solid,color:colors.paper}},
    grid:{vertLines:{visible:false},horzLines:{visible:false}},
    rightPriceScale:{borderVisible:false,minimumWidth:77,scaleMargins:{top:.06,bottom:.06},alignLabels:true},
    timeScale:{ensureEdgeTickMarksVisible:true,timeVisible:!daily,secondsVisible:false,rightOffset:11,barSpacing:6,minBarSpacing:3,borderVisible:false,
      tickMarkFormatter:(stamp,kind)=>kind>=3&&!daily?fmt(stamp).slice(11):fmt(stamp).slice(5,10)},
    localization:{locale:'zh-CN',timeFormatter:fmt,priceFormatter:p=>priceText(p,market.symbol),tickmarksPriceFormatter:list=>list.map(()=>'')},
    handleScroll:{vertTouchDrag:false},handleScale:{axisPressedMouseMove:{time:true,price:false}}
  })
  const levels=[...decision.rows.map(r=>r.price),decision.invalid].filter(Number.isFinite)
  const candleStyle=()=>({upColor:colors.up,downColor:colors.down,wickUpColor:colors.up,wickDownColor:colors.down})
  const series=chart.addSeries(CandlestickSeries,{
    ...candleStyle(),borderVisible:false,priceLineVisible:false,lastValueVisible:false,
    autoscaleInfoProvider:base=>{
      const source=base()
      if (!source?.priceRange) return source
      const r=source.priceRange
      return {...source,priceRange:{minValue:Math.min(...levels,r.minValue),maxValue:Math.max(...levels,r.maxValue)}}
    }
  })
  series.setData(candles.map(b=>({time:b.t/1000,open:b.o,high:b.h,low:b.l,close:b.c})))
  const lines=levels.map((price,i)=>{
    const invalid=i===9, side=decision.rows[i]?.side
    const color=()=>invalid?colors.warn:!side?colors.accent:side>0?colors.up:colors.down
    const theme=()=>({color:color()+(!side?'':'73'),axisLabelColor:color(),axisLabelTextColor:colors.paper})
    const line=series.createPriceLine({price,...theme(),lineWidth:1,lineStyle:invalid?LineStyle.Dashed:LineStyle.Solid,
      title:invalid?'作废':'',axisLabelVisible:true})
    return ()=>line.applyOptions({price:levels[i],...theme()})
  })
  series.attachPrimitive(liquidationBars(series,market,colors))
  const scheme=matchMedia('(prefers-color-scheme: dark)')
  const refresh=()=>{
    readColors()
    chart.applyOptions({layout:{background:{type:ColorType.Solid,color:colors.paper},textColor:colors.soft}})
    series.applyOptions(candleStyle())
    lines.forEach(update=>update())
  }
  scheme.addEventListener('change',refresh)
  const timer=setInterval(()=>{
    if (market.price>0 && market.price!==levels[4]) {
      levels[4]=market.price
      lines[4]()
    }
  },250)
  return ()=>{
    clearInterval(timer)
    scheme.removeEventListener('change',refresh)
    chart.remove()
  }
}
