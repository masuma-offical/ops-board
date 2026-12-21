const $=id=>root.getElementById(id)
const day=(date,n)=>new Date(Date.parse(date)+86400000*n).toISOString().slice(0,10)
const fmt=n=>n.toLocaleString('zh-CN'),sum=a=>a.reduce((s,v)=>s+v,0),pct=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—'
