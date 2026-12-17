const fs=require('fs');
function sec(p, start, end){
  const s=fs.readFileSync(p,'utf8');
  const a=s.indexOf(start);
  const b=s.indexOf(end,a);
  console.log('---'+p+'---');
  console.log(a,b);
  if(a>=0&&b>a) console.log(s.slice(a,b));
}
sec('public/html/documents.html','<div class="table-controls">','</div>\n                        </div>\n                        <div class="table-wrapper">');
