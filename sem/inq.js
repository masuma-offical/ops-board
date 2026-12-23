const mode={all:true,sent:true},areas={"美洲": ["乌拉圭", "伯利兹", "加拿大", "危地马拉", "厄瓜多尔", "古巴", "哥伦比亚", "哥斯达黎加", "圣卢西亚", "圣基茨和尼维斯", "圣文森特和格林纳丁斯", "圭亚那", "墨西哥", "多米尼克", "多米尼加", "委内瑞拉", "安圭拉", "安提瓜和巴布达", "尼加拉瓜", "巴哈马", "巴巴多斯", "巴拉圭", "巴拿马", "巴西", "库拉索", "开曼群岛", "智利", "格林纳达", "波多黎各", "洪都拉斯", "海地", "牙买加", "特克斯和凯科斯群岛", "特立尼达和多巴哥", "玻利维亚", "百慕大", "秘鲁", "美国", "美属维尔京群岛", "苏里南", "萨尔瓦多", "阿根廷", "阿鲁巴"], "亚洲其他": ["不丹", "中国", "乌兹别克斯坦", "亚美尼亚", "印度", "台湾", "吉尔吉斯斯坦", "哈萨克斯坦", "土库曼斯坦", "塔吉克斯坦", "孟加拉国", "尼泊尔", "巴基斯坦", "斯里兰卡", "日本", "格鲁吉亚", "蒙古", "阿塞拜疆", "阿富汗", "韩国", "马尔代夫"], "欧洲": ["丹麦", "乌克兰", "俄罗斯", "保加利亚", "克罗地亚", "冰岛", "匈牙利", "北马其顿", "塞尔维亚", "塞浦路斯", "希腊", "德国", "意大利", "拉脱维亚", "挪威", "捷克", "摩尔多瓦", "比利时", "法国", "波兰", "爱尔兰", "爱沙尼亚", "瑞典", "瑞士", "科索沃", "立陶宛", "英国", "荷兰", "葡萄牙", "西班牙", "阿尔巴尼亚", "马耳他"], "非洲": ["乌干达", "乍得", "佛得角", "冈比亚", "几内亚", "几内亚比绍", "刚果(金)", "利比亚", "利比里亚", "加纳", "加蓬", "南苏丹", "南非", "博茨瓦纳", "卢旺达", "吉布提", "喀麦隆", "坦桑尼亚", "埃及", "埃塞俄比亚", "塞内加尔", "塞拉利昂", "塞舌尔", "多哥", "安哥拉", "尼日利亚", "尼日尔", "布基纳法索", "布隆迪", "摩洛哥", "斯威士兰", "毛里塔尼亚", "毛里求斯", "津巴布韦", "科摩罗", "科特迪瓦", "突尼斯", "索马里", "纳米比亚", "肯尼亚", "苏丹", "莫桑比克", "莱索托", "贝宁", "赞比亚", "赤道几内亚", "阿尔及利亚", "马拉维", "马达加斯加", "马里"], "中东": ["也门", "以色列", "伊拉克", "伊朗", "卡塔尔", "叙利亚", "土耳其", "巴林", "沙特阿拉伯", "科威特", "约旦", "阿拉伯联合酋长国", "阿曼", "黎巴嫩"], "东南亚": ["印度尼西亚", "文莱", "新加坡", "柬埔寨", "泰国", "缅甸", "老挝", "菲律宾", "越南", "马来西亚"], "大洋洲": ["北马里亚纳群岛", "基里巴斯", "巴布亚新几内亚", "帕劳", "所罗门群岛", "斐济", "新西兰", "澳大利亚", "瑙鲁", "瓦努阿图", "萨摩亚"]};
const data=JSON.parse(root.querySelector('#summaryData').textContent),$=id=>root.getElementById(id),dates=data.dates,today=data.today;
const day=(s,n)=>new Date(Date.parse(s)+86400000*n).toISOString().slice(0,10);
function latestDay(){
  const now=new Date(Date.now()+8*3600000);
  const cutoff=day(now.toISOString().slice(0,10),now.getUTCHours()<18?-1:0);
  return dates.findLast(d=>d<=cutoff);
}
function ranges(end){
  const first=end.slice(0,8)+'01',last=day(first,-1),previous=day(end,-1);
  return [['最新一天',end,end],['前一天',previous,previous],['近7天',day(end,-6),end],['本月累计',first,end],['上月',last.slice(0,8)+'01',last],['自定义']];
}
const fmt=n=>n.toLocaleString('zh-CN'),sum=a=>a.reduce((s,v)=>s+v,0),pct=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—';
$('filters').innerHTML=ranges(today).map(([k],i)=>'<button type=button data-i="'+i+'">'+k+'</button>').join('');
$('scope').textContent='询盘分配登记表 · 有日期的记录覆盖 '+dates[0]+' 至 '+dates.at(-1)+'。另有 '+fmt(data.missing)+' 条记录缺少分配日期，未计入日期筛选。';
for(let k of ['from','to']){$(k).max=today;$ (k).min=dates[0]}
let token=0;

async function selectRange(l,r){
const ticket=++token;
let i=dates.findIndex(d=>d>=l),j=dates.findLastIndex(d=>d<=r);
let result=[[0,0,0,0,0,0],[0,0,0,0,0],[],[]];
if(i>=0&&i<=j){
const bytes=Uint8Array.from(atob(data.blocks[i]),c=>c.charCodeAt(0));
const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
result=(await new Response(stream).json())[j-i]
}
if(ticket!==token)return;
const end=latestDay();
$('period').textContent=(l===r?l:l+' 至 '+r)+'　·　按客户去重　·　'+(!end||r>end?'所选时段数据可能不完整':'数据截至 '+end);
render(...result,l)
}
function choose(i){
[...$('filters').children].forEach((el,k)=>{el.classList.toggle('active',i===k);el.setAttribute('aria-pressed',i===k)});
$('custom').hidden=i!==5;
if(i!==5){
  const end=latestDay();
  if(!end){++token;$('period').textContent='暂无可用的完整日数据，请于北京时间 18:00 后查看。';$('report').textContent='';return}
  const [,l,r]=ranges(end)[i];
  $('from').value=l;$('to').value=r;update()
}
}
function update(){if($('from').value>$('to').value){$('to').setCustomValidity('结束日期不能早于开始日期');$('to').reportValidity();return}
selectRange($('from').value,$('to').value).catch(()=>{$('report').textContent='请使用新版 Chrome 或 Edge 打开此页面。'})}
$('custom').oninput=()=>$('to').setCustomValidity('');
$('custom').onsubmit=e=>{e.preventDefault();update()};
$('filters').onclick=e=>{if(e.target.tagName==='BUTTON')choose(+e.target.dataset.i)};
function render(src,groups,all,assigned,start){
const three=start>='2026-08-01';
const visible=three?groups.slice(0,3):groups;

const total=sum(src),sent=sum(groups),palette=['#f07818','#3265c8','#8960c7','#d6a01f','#169681','#9ba9bb'];
const cards=[['总询盘量',fmt(total)],['分发数量',fmt(sent)]];
function metric([label,count],idx){
const ink=idx?'#3265c8':'#e5690a';
return '<article class=metric style="--accent:'+ink+'"><div class=big>'+label+'<small>按客户去重</small></div><strong>'+count+'</strong></article>'
}
let angle=0;const stops=src.map((n,k)=>{let a=angle;angle+=total?n/total*360:0;return palette[k]+' '+a+'deg '+angle+'deg'});
const source='<article><h3>询盘来源</h3><small>占总询盘量的比例</small><div class=breakdown><div class=ring style="background:'+(total?'conic-gradient('+stops.join(',')+')':'#eee')+'"><div>'+fmt(total)+'<small>总询盘量</small></div></div><div class=legend>'+['WhatsApp','网站留言','后台订单','会员注册','邮件','其他'].map((s,k)=>'<p><em style="background:'+palette[k]+'"></em>'+s+'<b>'+fmt(src[k])+'</b><span>'+pct(src[k],total)+'</span></p>').join('')+'</div></div></article>';
function line(label,v,max,n,color){return '<div class=row><div>'+label+'</div><div class=track><i style="width:'+100*v/(max||1)+'%;background:'+color+'"></i></div><b>'+fmt(v)+'</b><span>'+pct(v,n)+'</span></div>'}
const team='<article class="group'+(three?' three':'')+'"><h3>每组分发数量</h3><small>占全部已分发客户的比例</small><div class=list>'+visible.map((v,k)=>line('一二三四五'[k]+'组',v,Math.max(...groups),sent,'#f07818')).join('')+'</div></article>';
$('report').innerHTML='<div class=grid>'+cards.map(metric).join('')+'</div><div class=pair>'+source+team+'</div><div class=pair><article id=all></article><article id=sent></article></div>';

function rank(id,values,n,title,color,open=false){
const entries=values.map((v,k)=>[data.countries[k],v]).filter(([s,v])=>v&&s!=='未识别地区').sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'zh-CN'));
const missing=n-sum(entries.map(e=>e[1])), panel=$(id),regional=mode[id];
panel.style.setProperty('--ink',color);
panel.innerHTML='<div class=heading><h3>'+title+'</h3><div class=switch><button aria-pressed="'+regional+'">按区域</button><button aria-pressed="'+!regional+'">国家排名</button></div></div><div class=caption><small>共 '+entries.length+' 个国家或地区 · 未识别 '+fmt(missing)+'</small><button class=more></button></div><div class=list></div>';
panel.querySelectorAll('.switch button').forEach((button,i)=>button.onclick=()=>{mode[id]=!i;rank(id,values,n,title,color)});
const list=panel.querySelector('.list'),more=panel.querySelector('.more');
if(!entries.length){more.hidden=true;list.innerHTML='<div class=none>该时段暂无已识别的国家或地区</div>';return}
if(!regional){
more.hidden=entries.length<=10;more.textContent=open?'收起':'查看全部';
more.onclick=()=>rank(id,values,n,title,color,!open);
list.innerHTML=entries.slice(0,open?undefined:10).map(([s,v],k)=>line('<span class=rank>'+(k+1)+'</span> '+s,v,entries[0][1],n,color)).join('');return
}
const zones=Object.keys(areas).map(zone=>{
 const rows=entries.filter(([s])=>areas[zone].includes(s));
 return {zone,rows,count:sum(rows.map(r=>r[1]))}
}).sort((a,b)=>b.count-a.count);
list.innerHTML=zones.map(({zone,rows,count})=>{
 const head='<strong>'+zone+'</strong><small>'+rows.length+' 个国家或地区</small><b>'+fmt(count)+'</b><span>'+pct(count,n)+'</span>';
 if(!count)return '<div class="regionHead zero">'+head+'</div>';
 return '<details class=zone><summary class=regionHead>'+head+'</summary><div class=inside><div class=labels>国家或地区<b>数量</b><span>区内占比</span></div>'+rows.map(([s,v])=>line(s,v,rows[0][1],count,color)).join('')+'</div></details>'
}).join('')+'<small class=help>点击区域查看国家明细。区域占比按本卡总量计算，含未识别地区。</small>';
const items=[...list.querySelectorAll('details')];
const refresh=()=>more.textContent=items.every(d=>d.open)?'全部收起':'全部展开';
items.forEach(d=>d.ontoggle=refresh);
more.onclick=()=>{const next=!items.every(d=>d.open);items.forEach(d=>d.open=next);refresh()};refresh()
}
rank('all',all,total,'总询盘来源国家','#3265c8');rank('sent',assigned,sent,'分发询盘来源国家','#f07818')
}
choose(0)
