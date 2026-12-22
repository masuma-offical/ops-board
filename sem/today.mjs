import {gzipSync,gunzipSync} from 'node:zlib'
import {readFileSync,writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {collectSem,verifyInquiries} from './index.mjs'

function requireValid(ok){if(!ok)throw Error('Invalid update boundary')}
const unpack=b=>JSON.parse(gunzipSync(Buffer.from(b,'base64')))
const pack=rows=>gzipSync(JSON.stringify(rows)).toString('base64')

// A block holds de-duplicated results for one start day and every end day.
// Never add today's count to a prior total: repeat customers cross days.
export function mergeInquiries(old,live,today){
  if(live.today!==today || old.today>today)return old
  if(old.dates.at(-1)===today && live.dates.at(-1)!==today)return old
  const countries=[...new Set([...old.countries,...live.countries])]
  const historical=old.dates.filter(d=>d<today)
  const dates=live.dates.at(-1)===today?[...historical,today]:historical
  const blocks=dates.map((start,i)=>{
    const rows=start===today?[]:unpack(old.blocks[i]).slice(0,historical.length-i)
    if(countries.length>old.countries.length){
      for(const row of rows)for(const k of [2,3])while(row[k].length<countries.length)row[k].push(0)
    }
    if(dates.at(-1)===today){
      const j=live.dates.findIndex(d=>d>=start)
      const [src,groups,all,sent]=unpack(live.blocks[j]).at(-1)
      const map=values=>countries.map(n=>values[live.countries.indexOf(n)]??0)
      rows.push([src,groups,map(all),map(sent)])
    }
    return pack(rows)
  })
  return verifyInquiries({dates,countries,blocks,today,missing:live.missing})
}

export function update(html,live,today){
  function replace(id,fn){
    const marker='<script type="application/json" id="'+id+'">'
    const start=html.indexOf(marker)+marker.length
    const end=html.indexOf('</script>',start)
    requireValid(start>=marker.length&&end>start&&html.lastIndexOf(marker)===start-marker.length)
    const value=fn(JSON.parse(html.slice(start,end)))
    html=html.slice(0,start)+JSON.stringify(value).replaceAll('<','\\u003c')+html.slice(end)
  }
  if(live.inq?.today===today){
    replace('summaryData',old=>mergeInquiries(old,live.inq,today))
  }
  if(live.ads?.db[today] && live.ads.stamp.startsWith(today)){
    const match=[...html.matchAll(/const stamp="(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)";/g)]
    requireValid(match.length===1)
    const prior=match[0][1]
    if(prior<live.ads.stamp){
      replace('adSnapshot',old=>({...old,[today]:live.ads.db[today]}))
      html=html.replace(match[0][0],'const stamp="'+live.ads.stamp+'";')
    }
  }
  return html
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const path='dist/index.html'
    const original=readFileSync(path,'utf8')
    const today=new Date(Date.now()+28800000).toISOString().slice(0,10)
    const live=await collectSem(false)
    requireValid(live.inq&&live.ads)
    const next=update(original,live,today)
    if(next!==original){
      writeFileSync(path,next)
      writeFileSync('dist/changed','yes')
    }
  }catch{console.error('Today refresh failed; keeping the last encrypted dashboard.');process.exitCode=1}
}
