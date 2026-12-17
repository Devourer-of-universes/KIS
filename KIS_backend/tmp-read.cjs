const fs=require('fs');
function lines(p,from,to){ const s=fs.readFileSync(p,'utf8').split(/\r?\n/); return s.slice(from,to).join('\n'); }
console.log('---DOC CONTROLS---');
console.log(lines('public/html/documents.html',140,176));
console.log('---TASK RECENT CONTROLS---');
console.log(lines('public/html/tasks.html',128,170));
