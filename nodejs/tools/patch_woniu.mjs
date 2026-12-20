import fs from 'node:fs';

const routerFile = 'src/router.js';
let router = fs.readFileSync(routerFile, 'utf8');
const importAnchor = 'import jinpai from \'./spider/video/jinpai.js\';';
if (!router.includes('spider/video/woniu.js')) {
    if (!router.includes(importAnchor)) { console.log('ERR router import anchor missing'); process.exit(1); }
    router = router.replace(importAnchor, importAnchor + '\nimport woniu from \'./spider/video/woniu.js\';');
}
if (!/\bwoniu,/.test(router.slice(router.indexOf('const spiders = ['), router.indexOf('const spiders = [') + 900))) {
    const start = router.indexOf('const spiders = [');
    if (start < 0) { console.log('ERR spiders array missing'); process.exit(1); }
    const end = router.indexOf('];', start);
    if (end < 0) { console.log('ERR spiders array end missing'); process.exit(1); }
    const block = router.slice(start, end);
    if (!block.includes('tingyoufm,')) { console.log('ERR tingyoufm anchor missing'); process.exit(1); }
    const patched = block.replace('tingyoufm,', 'tingyoufm, woniu,');
    router = router.slice(0, start) + patched + router.slice(end);
}
fs.writeFileSync(routerFile, router, 'utf8');
console.log('router ok, import=', router.includes('spider/video/woniu.js'));

const seedFile = 'src/util/site-seed.js';
let seed = fs.readFileSync(seedFile, 'utf8');
if (!seed.includes("nodejs_woniu")) {
    const anchor = "    {key: 'nodejs_gying'},";
    if (!seed.includes(anchor)) { console.log('ERR seed anchor missing'); process.exit(1); }
    seed = seed.replace(anchor, anchor + "\n    {key: 'nodejs_woniu'},");
    fs.writeFileSync(seedFile, seed, 'utf8');
}
console.log('seed ok, has=', seed.includes('nodejs_woniu'));
