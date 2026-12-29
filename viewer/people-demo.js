'use strict';
const people = [
  ['peak','山野','Discord','#e4ebff'],['cat','橘子汽水','Telegram','#ffeedc'],['forest','林间笔记','Discord','#dbf2ea'],
  ['night','Luna','Telegram','#eee8ff'],['sea','舟行','Discord','#dceffa'],['sunset','晚风','Telegram','#fbe4ea']
].map(([id,name,source,tint])=>({id,name,source,tint}));
const posts = [
  ['peak','14:32','盘中观察','指数又回到了上午的震荡区间，下午这一波回升的量能比早盘小一些。\n图里蓝线是今天的分时均价。','大盘','candles'],
  ['peak','13:46','盘中观察','午后第一小时，成交最活跃的还是上午那几个板块。先把量价变化记下来，收盘再对比。','成交量'],
  ['peak','11:28','早盘交流','上午走了两次回踩，第二次低点略高。下午主要看前高附近的成交。','盘中记录'],
  ['peak','昨天 16:05','收盘复盘','把这两天的波动区间放到一起了，尾盘的差异最明显。','复盘','line'],
  ['cat','14:28','行业速记','整理了一下今天几家公司的交流纪要，算力这块反复提到两个词：电力和交付周期。\n\n有个细节很有意思，讨论从「能拿到多少卡」变成了「机房什么时候能通电」。','算力'],
  ['cat','13:15','产业观察','上午的板块表现，放在一张图里看更直观。硬件和软件今天的走势差得有点远。','行业热度','sectors'],
  ['cat','10:32','行业速记','下午还有一场供应链交流，想听听他们怎么拆解设备交付到正式投运之间的时间差。','供应链'],
  ['cat','昨天 18:40','读书笔记','今天读到一句很喜欢的话：把判断和事实分开记，回头看的时候才知道自己错在了哪里。','随手记'],
  ['forest','14:16','宏观研究','把盘中两条曲线叠在了一起。午后开盘有过一段背离，最近半小时又靠拢了。','市场对比','line'],
  ['forest','12:08','研究备忘','下午重点看三件事：\n① 短端利率的变化\n② 成交额能否超过昨天同期\n③ 尾盘资金的方向','观察清单'],
  ['forest','09:22','宏观研究','今天先看汇率，再看利率。两个市场的开盘时间不同，做对比时要注意时间对齐。','宏观'],
  ['forest','昨天 17:30','研究备忘','复盘时发现昨天有一段数据缺失，已在表格里留空，没有用插值替代。','复盘'],
  ['night','14:05','海外速览','今晚的事件按北京时间排好了。先看数据发布，再看后面的问答环节。','日历'],
  ['night','11:26','海外速览','昨天的行业分布图，今天早盘的变化主要集中在科技板块。','行业热度','sectors'],
  ['night','昨天 20:45','读书笔记','把长报告里的假设单独摘了一页，明早再和原始数据一一核对。','随手记'],
  ['sea','13:59','量化交流','对照组重新跑完了。两条曲线都从零开始，方便比较相对变化。','对照实验','line'],
  ['sea','10:50','数据笔记','去掉开盘前五分钟，波动率就低了不少。下次把开盘和连续交易分开统计。','统计'],
  ['sea','昨天 15:38','数据笔记','今天把缺失样本和重复样本拆开统计了，明天补一份说明。','数据清理'],
  ['sunset','14:12','午后手记','把上周的观察清单重新翻了一遍，发现当时最关心的事反而没怎么记。今天开始给每条记录补一个问题。','手记'],
  ['sunset','昨天 16:20','复盘记录','今天的分时和成交量留个档。','复盘','candles']
].map(([author,time,channel,body,topic,art],index)=>({id:index,author,time,channel,body,topic,art}));

function chart(type){
  let shapes='';
  if(type==='sectors'){
    const tiles = [[5,5,135,105,'半导体','+3.28','#c54b59'],[143,5,108,105,'通信','+2.61','#dc6971'],[254,5,101,63,'软件','−1.43','#42a794'],[254,71,101,39,'银行','−0.84','#70b7a4'],[5,113,87,68,'电子','+1.86','#df747b'],[95,113,78,68,'电力','+1.22','#e59188'],[176,113,90,68,'汽车','−1.68','#369b8a'],[269,113,86,68,'医药','−2.15','#258274']];
    for(const [left,top,width,height,label,value,fill] of tiles){
      shapes+=`<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="${fill}" rx="3"/><text fill="white" text-anchor="middle" x="${left+width/2}" y="${top+height/2-2}" font-size="${width>100?15:12}" font-weight="600">${label}<tspan x="${left+width/2}" dy="16" font-size="11">${value}%</tspan></text>`;
    }
  }else{
    const candles = type==='candles';
    const label = (left,top,text,color='#8490a5')=>`<text x="${left}" y="${top}" font-size="10" fill="${color}">${text}</text>`;
    shapes+=label(12,19,candles?'模拟指数   ·   5 分钟':'日内走势对比','#364560');
    shapes+=label(204,19,candles?'━  分时均价':'━  指数 A','#4969e7');
    if(!candles) shapes+=label(280,19,'━  指数 B','#df9138');
    const levels=candles?['3,460','3,440','3,420','3,400','3,380']:['+1.0%','+0.5%','0.0%','−0.5%','−1.0%'];
    levels.forEach((level,index)=>{
      const top=34+index*30;
      shapes+=`<path d="M12 ${top}h294" stroke="#e3e9f3" stroke-dasharray="3 3"/>`+label(316,top+3,level);
    });
    ['09:30','10:30','11:30','13:30','14:30'].forEach((text,index)=>{shapes+=label(11+index*67,177,text)});
    const series=[95,84,89,72,69,78,73,97,103,89,87,96,108,101,92,98,114,103,119,112,95,102,84,88,77,62,71,67,56,47,58,49,43,66,76,71,92,86,78,84,89,72,83,67,73,61,69,57,55,66,51,45,54];
    const points=series.map((value,index)=>`${13+index*5.6},${value}`).join(' ');
    if(candles){
      series.forEach((value,index)=>{
        const open=series[index-1]||102, left=13+index*5.6, color=value<open?'#eb5e64':'#2ca58c';
        shapes+=`<path stroke="${color}" d="M${left} ${Math.min(open,value)-3-index%6}V${Math.max(open,value)+5+index%4}"/><rect fill="${color}" x="${left-1.9}" y="${Math.min(open,value)}" width="3.8" height="${Math.abs(open-value)}"/>`;
      });
      shapes+='<path d="M12 97Q44 72 84 95T149 91 195 68 237 76 304 70" stroke="#4563e1" stroke-width="1.7" fill="none"/>';
    }else{
      const other=series.map((value,index)=>`${13+index*5.6},${Math.round(97+(value-94)*0.75+10*Math.sin(index*.8)+24*Math.sin(index*.21))}`).join(' ');
      shapes+=`<polygon points="13,154 ${points} 304,154" fill="#587ae7" opacity=".08"/><polyline points="${other}" stroke="#edaa54" stroke-width="2" fill="none"/><polyline points="${points}" stroke="#486fe7" stroke-width="2" fill="none"/>`;
    }
  }
  return `<svg class="illustration" viewBox="0 0 360 186" role="img" aria-label="模拟${{line:'走势对比图',candles:'分时图',sectors:'行业热力图'}[type]}">${shapes}</svg>`;
}
window.peopleDemo = {people, posts, chart};
