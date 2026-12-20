const fs = require('fs');
const path = process.argv[2] || 'index.js';
const s = fs.readFileSync(path, 'utf8');
const re = /meta:\{key:"([^"]+)",name:"((?:[^"\\]|\\.)*)",type:(\d+)/g;
let m;
const metas = [];
while ((m = re.exec(s))) {
    let name = m[2];
    try {
        name = JSON.parse('"' + name + '"');
    } catch {}
    metas.push({key: m[1], name, type: +m[3], at: m.index});
}

const wanted = process.argv.slice(3);
const out = [];
for (let i = 0; i < metas.length; i++) {
    const cur = metas[i];
    if (wanted.length && !wanted.includes(cur.key)) continue;
    const start = i === 0 ? Math.max(0, cur.at - 60000) : metas[i - 1].at;
    const block = s.slice(start, cur.at);
    const hosts = [...new Set((block.match(/https?:\/\/[a-zA-Z0-9.\-]+/g) || []).map((u) => u.replace(/^https?:\/\//, '')))];
    const pairs = [];
    const pre = /type_id:"([^"]+)",\s*type_name:"((?:[^"\\]|\\.)*)"/g;
    let p;
    while ((p = pre.exec(block))) pairs.push(p[1] + '=' + p[2]);
    out.push({key: cur.key, name: cur.name, type: cur.type, size: block.length, hosts: hosts.slice(0, 12), classes: pairs});
}
for (const o of out) {
    console.log('### ' + o.key + ' | ' + o.name + ' | type ' + o.type + ' | block ' + o.size);
    console.log('  hosts: ' + o.hosts.join(', '));
    if (o.classes.length) console.log('  classes(' + o.classes.length + '): ' + o.classes.join(' , '));
}
