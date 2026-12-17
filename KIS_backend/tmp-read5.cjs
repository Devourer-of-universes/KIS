const fs=require('fs');
function show(p,s,e){ const l=fs.readFileSync(p,'utf8').split(/\r?\n/); console.log('---'+p+' '+s+'-'+e+'---'); for(let i=s;i<Math.min(e,l.length);i++) console.log(String(i+1).padStart(4)+'|'+l[i]); }
show('public/scripts/tasks.js', 4585, 4685);
