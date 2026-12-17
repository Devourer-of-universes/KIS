const fs=require('fs');
const js=fs.readFileSync('public/scripts/base.js','utf8');
const idx=js.indexOf('function renderGanttChart(tasks)');
console.log(js.slice(idx, idx+500));
