const hosts = process.argv.slice(2);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
async function probe(h) {
    const url = /^https?:\/\//.test(h) ? h : 'https://' + h;
    const t0 = Date.now();
    try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 12000);
        const r = await fetch(url + '/', {headers: {'User-Agent': UA}, redirect: 'follow', signal: ctl.signal});
        clearTimeout(timer);
        const text = await r.text();
        const title = (text.match(/<title>([^<]*)<\/title>/i) || [, ''])[1].trim().slice(0, 40);
        const hasVod = /vodshow|voddetail|\/vod\//.test(text);
        console.log(`${String(r.status).padEnd(4)} ${String(Date.now() - t0).padStart(5)}ms  ${url}  title="${title}"  vod=${hasVod ? 'Y' : 'n'}  len=${text.length}`);
    } catch (e) {
        console.log(`ERR  ${String(Date.now() - t0).padStart(5)}ms  ${url}  ${e.name}: ${e.message}`.slice(0, 160));
    }
}
(async () => {
    for (const h of hosts) await probe(h);
})();
