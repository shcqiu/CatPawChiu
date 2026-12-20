const fs = require('fs');
const path = process.argv[2] || 'index.js';
const s = fs.readFileSync(path, 'utf8');
const re = /meta:\{key:"([^"]+)",name:"((?:[^"\\]|\\.)*)",type:(\d+)/g;
let m;
const out = [];
while ((m = re.exec(s))) {
    let name = m[2];
    try {
        name = JSON.parse('"' + name + '"');
    } catch {}
    out.push({key: m[1], name, type: +m[3], at: m.index});
}
console.log('total', out.length);
for (const o of out) console.log(o.key + ' | ' + o.name + ' | ' + o.type + ' | ' + o.at);
