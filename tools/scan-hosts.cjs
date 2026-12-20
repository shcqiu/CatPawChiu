const fs = require('fs');
const s = fs.readFileSync(process.argv[2] || 'index.js', 'utf8');
const re = /meta:\{key:"([^"]+)",name:"((?:[^"\\]|\\.)*)",type:(\d+)/g;
let m;
const metas = [];
while ((m = re.exec(s))) {
    let name = m[2];
    try {
        name = JSON.parse('"' + name + '"');
    } catch {}
    metas.push({key: m[1], name, at: m.index});
}
const wanted = process.argv.slice(3);
for (let i = 0; i < metas.length; i++) {
    const cur = metas[i];
    if (wanted.length && !wanted.includes(cur.key)) continue;
    const start = i === 0 ? Math.max(0, cur.at - 80000) : metas[i - 1].at;
    const block = s.slice(start, cur.at);
    const hosts = (block.match(/https?:\/\/[a-zA-Z0-9.\-]+/g) || []).map((u) => u.replace(/^https?:\/\//, ''));
    const count = new Map();
    for (const h of hosts) count.set(h, (count.get(h) || 0) + 1);
    const list = [...count.entries()].sort((a, b) => b[1] - a[1]);
    console.log('### ' + cur.key + ' | ' + cur.name);
    console.log(list.map(([h, c]) => h + '(' + c + ')').join('  '));
}
