const fs=require('fs');
const css=fs.readFileSync('public/styles/base.css','utf8');
const idx=css.indexOf('.gantt-wrapper {');
console.log(css.slice(idx, idx+900));
