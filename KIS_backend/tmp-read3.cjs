const fs=require('fs');
function show(p, start, count){
  const lines=fs.readFileSync(p,'utf8').split(/\r?\n/);
  for(let i=start;i<Math.min(start+count,lines.length);i++) console.log(String(i+1).padStart(4)+'|'+lines[i]);
}
show('public/html/documents.html', 140, 70);
console.log('===');
show('public/html/documents.html', 175, 55);
console.log('===');
show('public/html/documents.html', 210, 45);
