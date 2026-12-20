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
const win = 20000;
for (const cur of metas) {
    if (wanted.length && !wanted.includes(cur.key)) continue;
    const block = s.slice(Math.max(0, cur.at - win), cur.at);
    const pairs = [];
    const pre = /type_id:"([^"]+)",\s*type_name:"((?:[^"\\]|\\.)*)"/g;
    let p;
    while ((p = pre.exec(block))) {
        const dec = (x) => {
            try {
                return JSON.parse('"' + x + '"');
            } catch {
                return x;
            }
        };
        pairs.push(dec(p[1]) + '=' + dec(p[2]));
    }
    const paths = [...new Set((block.match(/(?:get|post)\("\/[a-zA-Z0-9_\-/:]+"/g) || []))].map((x) => x.replace(/^(get|post)\("/, '').replace(/"$/, ''));
    console.log('### ' + cur.key + ' | ' + cur.name);
    if (pairs.length) console.log('  class: ' + pairs.join(' , '));
    if (paths.length) console.log('  routes: ' + paths.join(' '));
}
