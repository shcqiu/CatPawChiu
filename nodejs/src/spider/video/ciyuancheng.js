/**
 * 次元城（ciyuancheng）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';

var Aft="https://www.cycani.org";
function YGi(t){let e=String(t||"").trim();if(!e)return Aft;/^https?:\/\//i.test(e)||(e=`https://${e}`);try{let r=new URL(e);return["http:","https:"].includes(r.protocol)&&r.hostname?r.origin:Aft}catch{return Aft}}
function IFr(t){return{url:YGi(t?.url),username:String(t?.username||"").trim(),password:String(t?.password||"")}}
var sEe=async t=>IFr(await t.db.getObjectDefault("/ciyuancheng",{})),t5=async t=>(await sEe(t)).url;
var TFr="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",UV=24,SFr=100,wFr=new WeakMap;
function My(t){return String(t||"").replace(/&nbsp;/gi," ").replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim()}
function $V(t,e=1){let r=Number.parseInt(t,10);return Number.isSafeInteger(r)&&r>0?r:e}
function RFr(t,e){if(!t)return"";try{let r=new URL(String(t),e);return["http:","https:"].includes(r.protocol)?r.href:""}catch{return""}}
async function Ly(t,e,{query:r,body:n,token:i}={}){let s=new URL("/api"+e,t);for(let[l,x]of Object.entries(r||{}))x!=null&&x!==""&&s.searchParams.set(l,String(x));let a={headers:{"User-Agent":TFr,Accept:"application/json",Referer:t+"/","x-app-name":"cyc_web","x-app-version":"cycweb","x-time-zone":"Asia/Shanghai",...i?{Authorization:i}:{}},timeout:8e3,maxContentLength:3*1024*1024,maxRedirects:i||n?0:5,validateStatus:()=>!0},o;try{o=n===void 0?await we.get(s.href,a):await we.post(s.href,n,a)}catch{throw new Error("\u6B21\u5143\u57CE\u8BF7\u6C42\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u6216\u57DF\u540D")}let c=o.data;if(typeof c=="string")try{c=JSON.parse(c)}catch{throw new Error("\u6B21\u5143\u57CE\u63A5\u53E3\u672A\u8FD4\u56DE\u6709\u6548 JSON")}if(!c||typeof c!="object"||!Object.hasOwn(c,"code"))throw new Error("\u6B21\u5143\u57CE\u63A5\u53E3\u672A\u8FD4\u56DE\u6709\u6548 JSON");let u=Number(c.code);if(o.status<200||o.status>=300||u!==0){let l=o.status===401||[401,1001,1002].includes(u);throw Object.assign(new Error(l?"\u6B21\u5143\u57CE\u767B\u5F55\u5DF2\u5931\u6548":"\u6B21\u5143\u57CE\u63A5\u53E3\u8BF7\u6C42\u5931\u8D25\uFF08HTTP "+o.status+"\uFF0Ccode "+u+"\uFF09"),{authFailed:l})}return c.data}
function vft(t,e){let r=String(t?.video_id??t?.id??""),n=My(t?.title);return!/^\d+$/.test(r)||!n?null:{vod_id:r,vod_name:n,vod_pic:RFr(t.cover_url,e),vod_remarks:My(t.remarks)}}
function NFr(t,e,r){let n=(Array.isArray(t?.list)?t.list:[]).map(c=>vft(c,e)).filter(Boolean),i=$V(t?.pager?.page,r),s=$V(t?.pager?.page_size,UV),a=Number(t?.pager?.total),o=Number.isFinite(a)&&a>=0?a:n.length;return{page:i,pagecount:Math.max(1,Math.ceil(o/s)),limit:s,total:o,list:n}}
function KGi(t){let e=[];for(let[r,n,i]of[["tag","categories","\u9898\u6750"],["area","areas","\u5730\u533A"],["language","languages","\u8BED\u8A00"],["year","years","\u5E74\u4EFD"]]){let s=Array.isArray(t.filters?.[n])?t.filters[n]:[],a=[...new Set(s.map(My))].filter(o=>o&&o!=="\u5206\u7C7B\u8D44\u6E90\u4E0D\u4EE3\u8868\u5168\u90E8\u8D44\u6E90"&&o!=="\u5168\u90E8");a.length&&e.push({key:r,name:i,init:"",value:[{n:"\u5168\u90E8",v:""},...a.map(o=>({n:o,v:o}))]})}return e.push({key:"order_by",name:"\u6392\u5E8F",init:"update_time",value:[{n:"\u66F4\u65B0\u65F6\u95F4",v:"update_time"},{n:"\u70ED\u5EA6",v:"hits"},{n:"\u8BC4\u5206",v:"score"}]}),e}
async function DFr(t){let e=await Ly(t,"/index/recommend"),r=new Set;return(Array.isArray(e?.list)?e.list:[]).flatMap(n=>n?.videos||[]).map(n=>vft(n,t)).filter(n=>!n||r.has(n.vod_id)?!1:(r.add(n.vod_id),!0)).slice(0,UV)}
async function WGi(t){let e=await t5(t.server),[r,n]=await Promise.all([Ly(e,"/video-zones"),DFr(e).catch(()=>[])]),i=[],s={};for(let a of Array.isArray(r?.list)?r.list:[]){if(!a?.id||!a.name)continue;let o=String(a.id);i.push({type_id:o,type_name:My(a.name)}),s[o]=KGi(a)}return{class:i,filters:s,list:n}}
async function JGi(t){return{list:await DFr(await t5(t.server))}}
async function XGi(t){let e=await t5(t.server),r=t.body||{},n=String(r.id||"1"),i=$V(r.page),s=r.filters||r.extend||r.ext||{},a=s.order_by||s.by||s.sort||"update_time",o=await Ly(e,"/videos",{query:{page:i,page_size:UV,zone_id:{20:"1",21:"2"}[n]||n,tag:s.tag||s.class,year:s.year,area:s.area,language:s.language,order_by:a==="time"?"update_time":a}});return NFr(o,e,i)}
async function ZGi(t){let e=$V(t.body?.page),r=String(t.body?.wd||"").trim();if(!r)return{page:e,pagecount:1,limit:UV,total:0,list:[]};let n=await t5(t.server),i=await Ly(n,"/videos/search",{query:{q:r,page:e,page_size:UV}});return NFr(i,n,e)}
function kFr(t){return My(t).replace(/[$#]/g," ").trim()}
async function eQi(t,e,r){let n=[],i=new Set;for(let s=1;;s++){let a=await Ly(t,"/videos/"+e+"/sections",{query:{player_code:r,page:s,page_size:SFr}}),o=Array.isArray(a?.list)?a.list:[],c=0;for(let x of o){let d=String(x?.id||"");!/^\d+$/.test(d)||i.has(d)||(i.add(d),c++,n.push((kFr(x.title)||"\u7B2C"+(n.length+1)+"\u96C6")+"$section:"+d))}let u=$V(a?.pager?.page_size,SFr),l=Number(a?.pager?.total);if(!c||(Number.isFinite(l)?s*u>=l:o.length<u))break}return n}
async function tQi(t){let e=await t5(t.server),r=Array.isArray(t.body?.id)?t.body.id:[t.body?.id],n=[];for(let i of r.filter(Boolean)){let s=String(i).trim();try{s=String(JSON.parse(s)?.id||s)}catch{}if(!/^\d+$/.test(s))continue;let a=await Ly(e,"/videos/"+s),o=vft(a,e);if(!o)continue;let c=Array.isArray(a.play_from)?a.play_from:[],l=(await Promise.all(c.filter(d=>d?.code).map(async(d,f)=>({name:kFr(d.title)||"CYC_"+(f+1),episodes:await eQi(e,s,d.code)})))).filter(d=>d.episodes.length),x=d=>Array.isArray(d)?d.map(My).filter(Boolean).join(","):My(d);n.push({...o,vod_year:String(a.year||""),vod_area:My(a.area),type_name:x(a.categories),vod_actor:x(a.actor),vod_director:x(a.director),vod_content:My(a.description),vod_play_from:l.map(d=>d.name).join("$$$"),vod_play_url:l.map(d=>d.episodes.join("#")).join("$$$")})}return{list:n}}
async function rQi(t){let e=await sEe(t),r=wFr.get(t);return(!r||["url","username","password"].some(n=>r.setting[n]!==e[n]))&&(r={setting:e,token:"",loginPromise:null},wFr.set(t,r)),r}
async function CFr(t){if(t.token)return t.token;let{url:e,username:r,password:n}=t.setting;if(!r||!n)throw new Error("\u6B21\u5143\u57CE\u64AD\u653E\u9700\u8981\u767B\u5F55\uFF0C\u8BF7\u5728\u7AD9\u6E90\u8BBE\u7F6E\u4E2D\u586B\u5199\u8D26\u53F7\u548C\u5BC6\u7801");return t.loginPromise||(t.loginPromise=(async()=>{let i;try{i=await Ly(e,"/auth/login",{body:{username:r,password:n}})}catch{throw new Error("\u6B21\u5143\u57CE\u767B\u5F55\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8D26\u53F7\u3001\u5BC6\u7801\u6216\u7F51\u7EDC")}if(typeof i?.token!="string"||!i.token.trim())throw new Error("\u6B21\u5143\u57CE\u767B\u5F55\u672A\u8FD4\u56DE\u6709\u6548\u4EE4\u724C");return t.token=i.token.trim(),t.token})().finally(()=>{t.loginPromise=null})),t.loginPromise}
async function nQi(t){let e=String(t.body?.id||"").match(/^section:([1-9]\d*)$/);if(!e)throw new Error("\u6B21\u5143\u57CE\u64AD\u653E\u4FE1\u606F\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u8BE6\u60C5\u540E\u91CD\u8BD5");let r=await rQi(t.server),n=await CFr(r),i="/v2/sections/"+e[1]+"/play-url",s;try{s=await Ly(r.setting.url,i,{token:n})}catch(o){if(!o.authFailed)throw o;r.token===n&&(r.token=""),s=await Ly(r.setting.url,i,{token:await CFr(r)})}let a=String(s?.url||"").trim();if(!/^https?:\/\//i.test(a)||!RFr(a,r.setting.url))throw new Error("\u6B21\u5143\u57CE\u672A\u8FD4\u56DE\u6709\u6548\u64AD\u653E\u5730\u5740");return{parse:0,jx:0,url:a,header:{"User-Agent":TFr,Referer:r.setting.url+"/"}}}
var PFr={meta:{key:"ciyuancheng",name:"\u300C\u76F4\u300D\u6B21\u5143\u57CE",type:3},api:async t=>{t.post("/init",async()=>({})),t.post("/home",WGi),t.post("/homeVod",JGi),t.post("/category",XGi),t.post("/detail",tQi),t.post("/play",nQi),t.post("/search",ZGi)},check:t5};

export default {
    meta: {key: 'ciyuancheng', name: "次元城", type: 3},
    api: async (fastify) => {
        await PFr.api(fastify);
        // 真实探活：原实现只回配置地址，Cookie/域名失效时仍显示正常。
        const check = async (request) => {
            const t0 = Date.now();
            let url = '';
            try { url = await t5(request.server); } catch (_) {}
            try {
                const base = url || await t5(request.server);
                await Ly(base, '/video-zones');
                return {ok: true, url: base, ms: Date.now() - t0};
            } catch (e) {
                return {ok: false, url, ms: Date.now() - t0, message: String(e?.message || e)};
            }
        };
        fastify.get('/test', check);
        fastify.post('/test', check);
    },
};
