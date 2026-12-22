import {readFileSync} from 'node:fs'
import {gzipSync,gunzipSync} from 'node:zlib'
import {createHash} from 'node:crypto'

const file = name => readFileSync(new URL(name,import.meta.url),'utf8')
const countries=JSON.parse(file('countries.json'))
const iso=d=>d.toISOString().slice(0,10)
const shift=(d,n)=>iso(new Date(Date.parse(d)+86400000*n))
const date=d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d) && shift(d,0)===d
const count=n=>Number.isSafeInteger(n)&&n>=0
function check(ok){if(!ok)throw Error('Invalid dashboard aggregate')}

async function ranges(id,list){
  check(/^[\w-]{20,100}$/.test(id))
  const q=new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE'})
  for(const range of list)q.append('ranges',range)
  const r=await fetch('https://sheets.googleapis.com/v4/spreadsheets/'+id+'/values:batchGet?'+q,{
    headers:{Authorization:'Bearer '+process.env.GOOGLE_ACCESS_TOKEN},redirect:'error',signal:AbortSignal.timeout(60000)
  })
  check(r.ok)
  return (await r.json()).valueRanges.map(v=>v.values)
}

export function verifyInquiries(data){
  const {dates,countries,blocks,missing,today}=data
  check(date(today)&&count(missing)&&dates.length>0&&dates.length===blocks.length&&dates.at(-1)<=today)
  check(countries.every(n=>/^[\p{Script=Han}（）()· ]{1,40}$/u.test(n)))
  for(const [i,d] of dates.entries()){
    check(date(d)&&(!i||d>dates[i-1]))
    const rows=JSON.parse(gunzipSync(Buffer.from(blocks[i],'base64'),{maxOutputLength:16000000}))
    check(rows.length===dates.length-i)
    for(const row of rows){
      check(row.length===4)
      const totals=row.map((v,k)=>{
        check(v.length===[6,5,countries.length,countries.length][k]&&v.every(count))
        return v.reduce((a,b)=>a+b,0)
      })
      check(totals[0]===totals[2]&&totals[1]===totals[3]&&totals[0]>=totals[1])
    }
  }
  return {dates,countries,blocks,missing,today}
}

async function inquiries(id){
  const [rows]=await ranges(id,['A1:A1000'])
  const [version,n,hash]=rows[0][0].split(':')
  check(version==='inq1'&&count(+n)&&+n<1000)
  const raw=rows.slice(1,1+Number(n)).map(r=>r[0]).join('')
  check(createHash('sha256').update(raw).digest('hex')===hash)
  return verifyInquiries(JSON.parse(raw))
}

const device={MOBILE:'手机',DESKTOP:'计算机',TABLET:'平板电脑',CONNECTED_TV:'电视屏幕',OTHER:'其他',UNKNOWN:'其他',UNSPECIFIED:'其他'}
const cents=n=>Math.round(n*100)
// Match the local report's half-even rounding at exact binary ties.
function percentage(rate){
  const n=rate*100
  const rounded=Number.isInteger(n*8)&&Math.abs(n*8)%4===1 ? Math.trunc(n*100)/100 : n
  return rounded.toFixed(2)+'%'
}
async function ads(id){
  const status=async()=> (await ranges(id,["'同步状态'!A2:H2"]))[0][0]
  const before=await status()
  const [slot,end,stamp,state,...counts]=before
  check(['A','B'].includes(slot)&&date(end)&&state==='成功'&&counts.length===4)
  check(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp)&&stamp.startsWith(end))
  const tabs=['每日广告数据','国家数据','设备数据','转化操作']
  const cols=slot==='A'?['A1:L','A1:E','A1:E','A1:D']:['N1:Y','G1:K','G1:K','F1:I']
  const sets=await ranges(id,tabs.map((t,i)=>{
    check(count(+counts[i])&&+counts[i]>0&&+counts[i]<500000)
    return "'"+t+"'!"+cols[i]+(+counts[i]+1)
  }))
  check(JSON.stringify(before)===JSON.stringify(await status()))
  const db=decodeAds(sets,counts,end)
  const first=Object.keys(db).sort()[0]
  check(date(first)&&first>=shift(end,-3650))
  const sorted={}
  for(let d=first;d<=end;d=shift(d,1)){
    const v=db[d]||[[0,0,0,0,0,0],[],[],'—',[]]
    if(d!==end){
      for(const j of [0,1])check(v[1].reduce((s,r)=>s+r[j+1],0)===v[0][j])
      check(Math.abs(v[4].reduce((s,r)=>s+r[1],0)-v[0][2])<=Math.max(1,v[4].length))
    }
    sorted[d]=v
  }
  const daily={db:sorted,stamp}
  try{
    const [extra]=await ranges(id,["'同步状态'!J1"])
    return overlayToday(daily,extra?.[0]?.[0])
  }catch{return daily}
}

function decodeAds(sets,counts,end){
  const db={}
  for(const [i,rows] of sets.entries()){
    check(rows.length===+counts[i]+1&&rows[0][0]==='日期'&&rows[0][1]===['点击次数','国家或地区定位编号','设备','转化操作'][i])
    for(const row of rows.slice(1)){
      const [d,k,a,b,c,all,interactions,rate]=row
      check(date(d)&&d<=end&&row.length===[12,5,5,4][i]&&row.slice(i?2:1).every(Number.isFinite))
      if(!i){
        check(!db[d]&&count(k)&&count(a)&&count(interactions))
        db[d]=[[k,a,cents(b),cents(c),cents(all),interactions],[],[],percentage(rate),[]]
      }else if(i===3){
        check(['WhatsApp','WhatsApp点击','邮箱','提交表单','成功页面'].includes(k))
        db[d][4].push([k,cents(a),cents(b)])
      }else{
        check(i===1?/^\d+$/.test(k):Object.hasOwn(device,k))
        db[d][3-i].push([i===1?countries[k]||'未识别地区':device[k],a,b,cents(c)])
      }
    }
  }
  return db
}

export function overlayToday(daily,raw,now=new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ')){
  if(!raw)return daily
  const {stamp,rows}=JSON.parse(raw)
  const day=now.slice(0,10)
  if(typeof stamp!=='string'||!stamp.startsWith(day+' ')||stamp<=daily.stamp||stamp>now)return daily
  check(/^\d{4}-\d\d-\d\d ([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(stamp))
  check(rows.length===4&&rows[0].length===1&&rows.every(set=>set.every(row=>row[0]===day)))
  const sets=rows.map((set,i)=>[['日期',['点击次数','国家或地区定位编号','设备','转化操作'][i]],...set])
  const db=decodeAds(sets,rows.map(set=>set.length),day)
  return {db:{...daily.db,[day]:db[day]},stamp}
}

function demo(){
  const today=iso(new Date(Date.now()+28800000))
  const dates=Array.from({length:65},(_,i)=>shift(today,i-64))
  const blocks=dates.map((_,i)=>gzipSync(JSON.stringify(dates.slice(i).map((_,j)=>{
    const n=j+1
    return [[6,3,1,1,1,0],[2,3,2,0,0],[8,4],[5,2]].map(a=>a.map(x=>x*n))
  }))).toString('base64'))
  const db=Object.fromEntries(dates.map((d,i)=>[d,[[30,600,200,3000+i*40,300,30],[['手机',30,600,200]],[['南非',30,600,200]],'6.67%',[['提交表单',200,300]]]]))
  return {inq:{today,dates,countries:['南非','英国'],missing:0,blocks},ads:{db,stamp:today+' 06:00:00'}}
}

export async function collectSem(mock){
  try{
    if(mock)return demo()
    const {INQUIRIES_SHEET_ID,ADS_SHEET_ID}=process.env
    return {inq:INQUIRIES_SHEET_ID?await inquiries(INQUIRIES_SHEET_ID):null,ads:ADS_SHEET_ID?await ads(ADS_SHEET_ID):null}
  }catch{throw Error('SEM aggregate verification failed. Publication stopped.')}
}

export function panel(id,payload){
  const isAds=id==='ads'
  const json=JSON.stringify(isAds?payload.db:payload).replaceAll('<','\\u003c')
  const js=(isAds?file('helpers.js')+';\n':'')+file(id+'.js')
  return '<div><template><style>'+file('base.css')+'</style>'+file(id+'.html')+
    '<script type="application/json" id="'+(isAds?'adSnapshot':'summaryData')+'">'+json+'</script></template>'+
    '<script>(()=>{const host=document.currentScript.parentElement,root=host.attachShadow({mode:"open"});'+
    'root.append(host.querySelector("template").content);const stamp='+JSON.stringify(payload.stamp||'')+';\n'+js+'\n})();</script></div>'
}
