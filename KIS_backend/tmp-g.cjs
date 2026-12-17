const fs=require('fs');
const html=fs.readFileSync('public/html/base.html','utf8');
const idx=html.indexOf('id="ganttPrevBtn"');
console.log(html.slice(idx-40, idx+160));
