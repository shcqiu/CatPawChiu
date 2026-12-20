import fs from 'node:fs';
const file = process.argv[2];
const raw = fs.readFileSync(file, 'utf8');
const data = JSON.parse(raw);
const hits = [];
const walk = (node, path) => {
    if (node === null || typeof node !== 'object') {
        if (typeof node === 'string' && node.includes('shcqiu')) hits.push(path);
        return;
    }
    for (const [k, v] of Object.entries(node)) walk(v, path ? `${path}/${k}` : `/${k}`);
};
walk(data, '');
console.log('hits=', hits.length);
for (const p of hits.slice(0, 5)) {
    console.log('path=', p);
    const parts = p.split('/').filter(Boolean);
    const parent = parts.slice(0, -1).reduce((o, k) => o?.[k], data);
    if (parent && typeof parent === 'object') {
        console.log('  keys=', Object.keys(parent).join(','));
        for (const [k, v] of Object.entries(parent)) {
            console.log('   ', k, '=', typeof v === 'string' ? (k.toLowerCase().includes('pass') || k.toLowerCase().includes('pwd') ? `[len ${v.length}]` : v) : typeof v);
        }
    }
}
