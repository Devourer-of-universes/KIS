const fs=require('fs');
const js=fs.readFileSync('public/scripts/base.js','utf8');
const idx = js.indexOf("class=\"empty-tasks\"");
console.log(js.slice(idx, idx+80));
const idx2 = js.indexOf("function renderFullscreenTasks");
console.log(js.slice(idx2, idx2+260));
