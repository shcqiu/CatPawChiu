/**
 * 韩小圈（hanxiaoquan）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';
import https from 'node:https';
import tls from 'node:tls';
import dns from 'node:dns';

// 上游采集 worker 的真实业务域名是 hanxiaoquan.hanju.workers.dev，但其 SNI 在部分网络
// 被阻断（TLS 握手直接 ECONNRESET）。同一 Cloudflare Worker 另绑了 api.hanju.workers.dev，
// 其 SNI 畅通且指向同一后台，靠 HTTP Host 头路由到韩小圈 worker。
// 因此：TLS SNI 固定用 apiSNI，HTTP Host 头保持 bizHost，Origin/Referer 保持 bizHost。
var oft="https://hanxiaoquan.hanju.workers.dev",apiSNI="api.hanju.workers.dev",bizHost="hanxiaoquan.hanju.workers.dev",dGi="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36",fGi=[{type_id:"0",type_name:"\u97E9\u5267"},{type_id:"1",type_name:"\u97E9\u5F71"},{type_id:"2",type_name:"\u65E5\u97E9\u7EFC"},{type_id:"3",type_name:"\u65E5\u97E9\u6F2B"},{type_id:"100",type_name:"\u70ED\u95E8"}];
var fallbackIps=['67.228.235.91','202.182.98.125','208.43.237.140','104.21.8.172','172.67.157.186'];
var ipCache={ips:[],at:0};
function cft(t){return String(t||"").replace(/\/+$/,"")}
function Tg(t){return String(t||"").replace(/\s+/g," ").trim()}
function pGi(t){let e=String(t||"").trim();return e?e.startsWith("//")?"https:"+e:/^https?:\/\//i.test(e)?e:cft(oft)+(e.startsWith("/")?e:"/"+e):""}
function cFr(){let t=cft(oft);return{"Host":bizHost,"User-Agent":dGi,Accept:"application/json, text/plain, */*","Content-Type":"application/json",Origin:t,Referer:t+"/"}}
async function apiIps(){
    if(ipCache.ips.length&&Date.now()-ipCache.at<60000)return ipCache.ips;
    let ips=[];
    for(const doh of ['https://223.5.5.5/resolve','https://doh.pub/dns-query']){
        try{
            let r=await we.get(doh,{params:{name:apiSNI,type:'A'},headers:{Accept:'application/dns-json'},timeout:3000,proxy:false,validateStatus:()=>true});
            let d=typeof r.data==='string'?JSON.parse(r.data):(r.data||{});
            let a=(Array.isArray(d.Answer)?d.Answer:[]).filter(x=>Number(x.type)===1&&/^\d+\.\d+\.\d+\.\d+$/.test(String(x.data||''))).map(x=>x.data);
            if(a.length){ips=a;break;}
        }catch(_){}
    }
    if(!ips.length){try{ips=await new Promise(res=>dns.resolve4(apiSNI,(e,a)=>res(e?[]:a)));}catch(_){}}
    ips=Array.from(new Set([...ips,...fallbackIps]));
    if(ips.length){ipCache.ips=ips;ipCache.at=Date.now();}
    return ips;
}
function agentFor(ip){
    let agent=new https.Agent({rejectUnauthorized:false,keepAlive:false});
    agent.createConnection=(opts,cb)=>{
        opts.servername=apiSNI;opts.host=ip;
        let s=tls.connect({host:ip,port:443,servername:apiSNI,rejectUnauthorized:false});
        s.once('secureConnect',()=>cb(null,s));
        s.once('error',e=>cb(e));
        return s;
    };
    return agent;
}
async function uft(t,e,r=3e4){
    let ips=await apiIps(),lastErr;
    for(const ip of ips.slice(0,5)){
        try{
            let n=await we('https://'+apiSNI+t,{method:"post",headers:cFr(),data:e||{},timeout:r,
                httpsAgent:agentFor(ip),proxy:false,validateStatus:()=>true,transformResponse:[x=>x]});
            let d=typeof n.data==='string'?JSON.parse(n.data):n.data;
            if(d&&d.code!==undefined&&Number(d.code)!==200){lastErr=new Error('code '+d.code);continue;}
            return d||{};
        }catch(err){lastErr=err;}
    }
    if(lastErr)throw lastErr;
    return {};
}
function lft(t){return{vod_id:String(t?.vod_id||""),vod_name:Tg(t?.vod_name),vod_pic:pGi(t?.vod_pic),vod_remarks:Tg(t?.vod_remarks||t?.vod_class),vod_year:Tg(t?.vod_year),vod_director:Tg(t?.vod_director),vod_actor:Tg(t?.vod_actor),vod_content:Tg(t?.vod_content)}}
function MN(t){return String(t||"").toLowerCase().replace(/\s+/g,"").replace(/[·•・\-—_:：,，.。'"“”‘’!?！？()（）\[\]【】]/g,"")}
function hGi(t,e){let r=MN(e),n=MN(t?.vod_name),i=MN(t?.vod_remarks),s=MN(t?.vod_actor),a=MN(t?.vod_director),o=MN(t?.vod_content);return r?n===r?1e4:n.startsWith(r)?8e3-n.length:n.includes(r)?6e3-n.indexOf(r):i.includes(r)?2500-i.indexOf(r):s.includes(r)?1800-s.indexOf(r):a.includes(r)?1500-a.indexOf(r):o.includes(r)?500-o.indexOf(r):0:0}
function mGi(t,e,r){let n=[],i=Array.isArray(t)?t:[];for(let s of i){let a=lft(s);if(!a.vod_id||!a.vod_name||r[a.vod_id])continue;let o=hGi(a,e);o<=0||(r[a.vod_id]=!0,a._searchScore=o,n.push(a))}return n}
function gGi(t){let e=lft(t);e.type_name=Tg(t?.vod_class),e.vod_area=Tg(t?.vod_area)||"\u97E9\u56FD";let n=(Array.isArray(t?.vod_play_url)?t.vod_play_url:[]).map((i,s)=>{let a=Tg(i?.t||i?.name)||"\u7B2C"+(s+1)+"\u96C6",o=String(i?.u||i?.url||"").trim();return o?a+"$"+o:""}).filter(Boolean).join("#");return e.vod_play_from=n?"\u9ED8\u8BA4\u7EBF\u8DEF":"",e.vod_play_url=n,e}
function yGi(t,e,r){let n=Number(t?.pagecount||t?.pageCount||t?.totalPage||0);return Number.isFinite(n)&&n>0?n:r.length>0?e+1:e}
async function bGi(t,e){return{}}
async function AGi(t,e){return{class:fGi,filters:{},list:[]}}
async function EGi(t,e){let r=String(t.body?.id||"0"),n=Number.parseInt(t.body?.page||1,10);(!n||n<1)&&(n=1);let i=await uft("/api/list",{c_id:r,page:String(n)}),s=(Array.isArray(i?.data)?i.data:[]).map(lft).filter(a=>a.vod_id&&a.vod_name);return{page:n,pagecount:yGi(i,n,s),limit:20,total:i?.total||s.length,list:s}}
async function vGi(t,e){let r=Array.isArray(t.body?.id)?t.body.id:[t.body?.id],n=[];for(let i of r){let s=String(i||"").trim();if(!s)continue;let a=await uft("/api/detail",{b_id:s});a?.data&&n.push(gGi(a.data))}return{list:n}}
async function _Gi(t,e){let r=String(t.body?.id||"").trim();return r?{parse:0,url:r,header:{"User-Agent":dGi,Accept:"*/*",Referer:cft(oft)+"/"}}:{parse:1,url:"",header:{}}}
async function IGi(t,e){let r=Tg(t.body?.wd),n=Number.parseInt(t.body?.page||1,10);if((!n||n<1)&&(n=1),!r)return{page:n,pagecount:1,limit:20,total:0,list:[]};let i={},s=[],a=n===1?5:n;for(let o=n;o<=a;o++){let c=await uft("/api/search",{keyword:r,page:String(o)},6e4),u=mGi(c?.data,r,i);if(s.push(...u),!Array.isArray(c?.data)||c.data.length<20||n>1)break}return s.sort((o,c)=>{let u=Number(c._searchScore||0)-Number(o._searchScore||0);return u!==0?u:o.vod_name.localeCompare(c.vod_name,"zh-CN")}),s.forEach(o=>{delete o._searchScore}),{page:n,pagecount:s.length>0?n+1:1,limit:20,total:s.length,list:s}}
var uFr={meta:{key:"hanxiaoquan",name:"\u300C\u76F4\u300D\u97E9\u5C0F\u5708",type:3},api:async t=>{t.post("/init",bGi),t.post("/home",AGi),t.post("/category",EGi),t.post("/detail",vGi),t.post("/play",_Gi),t.post("/search",IGi)}};

export default {
    meta: {key: 'hanxiaoquan', name: "韩小圈", type: 3},
    api: async (fastify) => {
        await uFr.api(fastify);
        if (typeof uFr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await uFr.check(request.server)}));
        }
    },
};
