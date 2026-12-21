(()=>{
const db=JSON.parse($('adSnapshot').textContent),ds=Object.keys(db),lastDay=ds.at(-1),month=lastDay.slice(0,8)+'01',prev=day(month,-1);
const isCurrent=lastDay===new Date(Date.now()+28800000).toISOString().slice(0,10);const presets=[[isCurrent?'今日':'截至日',lastDay,lastDay],[isCurrent?'昨日':'前一日',day(lastDay,-1),day(lastDay,-1)],['近7天',day(lastDay,-6),lastDay],[isCurrent?'本月':'截至月',month,lastDay],['上月',prev.slice(0,8)+'01',prev],['自定义']];
let metric=0,more=false,rows=[];
const dec=v=>v.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2}),cash=(n,d=1)=>d?'¥'+dec(n/100/d):'—',num=(v,i)=>i===2?dec(v/100):fmt(v);
const card=(s,v)=>'<div class=adMetric><span>'+s+'</span><strong>'+v+'</strong></div>';
$('adNav').innerHTML=presets.map(([s],i)=>'<button data-n="'+i+'">'+s+'</button>').join('');
for(const el of [$('adFrom'),$('adTo')]){el.min=ds[0];el.max=lastDay}
function select(i){
[...$('adNav').children].forEach((b,k)=>b.classList.toggle('on',i===k));
$('adDates').hidden=i!==5;
if(i!==5){$('adFrom').value=presets[i][1];$('adTo').value=presets[i][2];updateAds()}
}
$('adNav').onclick=e=>{if(e.target.tagName==='BUTTON')select(+e.target.dataset.n)};
$('adDates').oninput=()=>$('adTo').setCustomValidity('');
$('adDates').onsubmit=e=>{e.preventDefault();updateAds()};
function group(days,k){
const map=new Map();
for(const d of days)for(const [name,...v] of db[d][k]){
const row=map.get(name)||[0,0,0];v.forEach((n,i)=>row[i]+=n);map.set(name,row)
}return [...map]
}
function rank9(){
const list=rows.filter(r=>r[1][metric]>0).sort((a,b)=>b[1][metric]-a[1][metric]||a[0].localeCompare(b[0],'zh-CN')),total=sum(list.map(r=>r[1][metric]));
$('countries9').innerHTML='<div class=adHead><h3>国家或地区</h3><div class=adNav>'+['点击国家','展示国家','转化国家'].map((k,i)=>'<button data-key="'+i+'" class="'+(i===metric?'on':'')+'">'+k+'</button>').join('')+'</div></div><small>共 '+list.length+' 个国家或地区 · 按'+['点击次数','展示次数','转化次数'][metric]+'排序，占比按已列明地区合计计算</small>'+
(list.length?list.slice(0,more?undefined:10).map(([name,v],i)=>'<div class=adrow style="--bar:'+['#316bdb','#17947f','#f07818'][metric]+'"><div><label>'+(i+1)+'</label>'+name+'</div><i><i style="width:'+100*v[metric]/list[0][1][metric]+'%"></i></i><b>'+num(v[metric],metric)+'</b><small>'+pct(v[metric],total)+'</small></div>').join(''):'<p>该时段暂无记录</p>')+(list.length>10?'<button class=expand>'+(more?'收起':'查看全部')+'</button>':'');
$('countries9').onclick=e=>{if(e.target.dataset.key!==undefined){metric=+e.target.dataset.key;more=false}else if(e.target.classList.contains('expand'))more=!more;else return;rank9()}
}
function actions10(days,conv,all){
const rows=group(days,4).filter(([,v])=>v[0]||v[1]).sort((a,b)=>b[1][0]-a[1][0]||b[1][1]-a[1][1]);
const panel=$('actions10');
let open=false;
function draw(){
panel.innerHTML='<div class=adHead><h3>转化操作</h3>'+(rows.length>5?'<button>'+(open?'收起':'查看全部（'+rows.length+'）')+'</button>':'')+'</div>';
if(!rows.length){panel.insertAdjacentHTML('beforeend','<small>所选时段暂无转化操作记录</small>');return}
const table=document.createElement('table');
table.innerHTML='<thead><tr><th>操作名称</th><th>转化次数</th><th>所有转化次数</th></tr></thead>';
const body=table.createTBody();
for(const [name,v] of rows.slice(0,open?undefined:5)){
const tr=body.insertRow();tr.insertCell().textContent=name;
tr.insertCell().textContent=dec(v[0]/100);tr.insertCell().textContent=dec(v[1]/100);
}
panel.append(table);
if(sum(rows.map(r=>r[1][0]))!==conv||sum(rows.map(r=>r[1][1]))!==all)panel.insertAdjacentHTML('beforeend','<small>分项按日保留两位小数，合计尾差以账户汇总为准。</small>');
const btn=panel.querySelector('button');if(btn)btn.onclick=()=>{open=!open;draw()}
}draw()
}

function updateAds(){
const l=$('adFrom').value,r=$('adTo').value;
if(l>r){$('adTo').setCustomValidity('结束日期不能早于开始日期');$('adTo').reportValidity();return}
const days=ds.filter(d=>d>=l&&d<=r),[click,imp,conv,cost,all,int]=[0,1,2,3,4,5].map(i=>sum(days.map(d=>db[d][0][i])));
$('adPeriod').textContent=l+' 至 '+r+'　·　付费流量　·　报表生成于 '+stamp+'（北京时间） · 数据截至 '+lastDay+(r===lastDay?'，当日数据未完整':'');
const top=card('总费用',cash(cost))+card('展示次数',fmt(imp))+card('点击次数',fmt(click))+card('点击率',imp?dec(click*100/imp)+'%':'—')+card('平均每次点击费用',cash(cost,click));
const info=card('转化次数',dec(conv/100))+card('平均每次转化费用',cash(cost,conv/100))+card(l===r?'转化率':'转化率（估算）',l===r?db[l][3]:int?dec(conv/int)+'%':'—');
const peak=Math.max(...days.map(d=>db[d][0][3]),1),tip=d=>d+'　'+cash(db[d][0][3]);
const chart='<article><h3>每日广告花费</h3><small id=adTip>'+tip(r)+'</small><div class=bars>'+days.map(d=>'<button class=bar9 aria-label="'+tip(d)+'" data-day="'+d+'" style="height:'+Math.max(.3,93*db[d][0][3]/peak)+'cqh"></button>').join('')+'</div><div class=axis><span>'+l.slice(5)+'</span><span>'+(l===r?'':r.slice(5))+'</span></div></article>';
$('adBody').innerHTML='<div class=metrics>'+top+'</div><div class=pair>'+chart+'<article><h3>转化表现</h3><div class=stats>'+info+'</div><h3 class=secondary>所有转化</h3><div class=stats>'+card('所有转化次数',dec(all/100))+card('费用 / 所有转化次数',cash(cost,all/100))+'</div><div id=actions10></div></article></div><article><h3>设备表现</h3><table><thead><tr><th>设备</th><th>点击次数</th><th>展示次数</th><th>转化次数</th></tr></thead><tbody>'+group(days,1).sort((a,b)=>b[1][0]-a[1][0]).map(([name,v])=>'<tr><td>'+name+'</td>'+v.map((n,k)=>'<td>'+num(n,k)+'</td>').join('')+'</tr>').join('')+'</tbody></table></article><article id=countries9 class=ranking></article>';
root.querySelectorAll('#ads .bar9').forEach(b=>b.onfocus=b.onpointerenter=b.onclick=()=>$('adTip').textContent=tip(b.dataset.day));
actions10(days,conv,all);rows=group(days,2);more=false;rank9()
}select(3)
})()
