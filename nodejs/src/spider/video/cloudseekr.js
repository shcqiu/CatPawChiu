/**
 * CLOUDSEEK（cloudseekr）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi, He, req_} from './douer-kit.js';

async function mr(t,e){return{}}
var _Cr=req_("node:crypto");
var Y0e="https://vidsite.cloudseekr.com";
function ECr(t){let e=String(t||"").trim();if(!e)return Y0e;/^https?:\/\//i.test(e)||(e=`https://${e}`);try{let r=new URL(e);return["http:","https:"].includes(r.protocol)&&r.hostname?r.origin:Y0e}catch{return Y0e}}
var U4=async t=>{let e=await t.db.getObjectDefault("/cloudseekr",{});return ECr(e?.url||Y0e)};
var dst=12,K0e=10,pst=(0,_Cr.randomBytes)(16).toString("hex"),vCr="",ZT=null,fst="";
function Ad(t){return String(t??"").replace(/\s+/g," ").trim()}
function eR(t){return Array.isArray(t)?t:[]}
function ICr(t){return Math.max(Number.parseInt(t,10)||1,1)}
function fj(t){let e=Number.parseInt(t,10);return Number.isFinite(e)&&e>0?e:0}
async function tR(t,e={},r){let i=(await we.post(`${r}${t}`,e,{headers:{Accept:"application/json, text/plain, */*","Content-Type":"application/json",Referer:`${r}/vid/pc/`}})).data||{};if(i.code!=="000000")throw new Error(Ad(i.message)||`CloudSeekr \u63A5\u53E3\u8FD4\u56DE ${i.code||"\u672A\u77E5\u9519\u8BEF"}`);return i.data}
async function hst(t){if(vCr!==t){if(!ZT||fst!==t){fst=t;let e=tR("/vidsite/vs/addAccessRecord",{fprint:pst,deviceType:2},t).then(()=>{ZT===e&&(vCr=t)}).finally(()=>{ZT===e&&(ZT=null,fst="")});ZT=e}await ZT}}
function U7i(t){return[{n:"\u5168\u90E8",v:"0"},...eR(t).map(e=>({n:Ad(e.name),v:String(e.id??"")})).filter(e=>e.n&&e.v)]}
function $7i(t){return[{key:"time",items:t?.timeCate},{key:"type",items:t?.typeCate},{key:"region",items:t?.regionCate}].filter(r=>eR(r.items).length>0).map(r=>({key:r.key,name:"",init:"0",value:U7i(r.items)}))}
function F7i(t={}){return{vod_id:String(t.id??""),vod_name:Ad(t.title),vod_pic:Ad(t.appCoverUrl||t.pcCoverUrl),vod_remarks:t.score==null?"":`${t.score}\u5206`}}
function SCr(t,e,r){let n=eR(t?.list).map(F7i).filter(i=>i.vod_id&&i.vod_name);return{page:e,pagecount:Math.max(Number(t?.pages)||1,1),limit:Number(t?.pageSize)||r,total:Number(t?.total)||n.length,list:n}}
async function q7i(t,e){await mr(t,e);try{await hst(await U4(t.server))}catch(r){console.warn("[cloudseekr][init]",r.message||r)}return{}}
async function j7i(t,e){try{let r=await U4(t.server);await hst(r);let i=eR(await tR("/vidsite/vs/qryColumn",{fprint:pst},r)).map(o=>({type_id:String(o.id??""),type_name:Ad(o.name)})).filter(o=>o.type_id&&o.type_name),s=await Promise.allSettled(i.map(o=>tR("/vidsite/vs/qryColumnCategory",{columnId:Number(o.type_id)},r))),a={};return s.forEach((o,c)=>{if(o.status!=="fulfilled")return;let u=$7i(o.value);u.length&&(a[i[c].type_id]=u)}),{class:i,filters:a}}catch(r){return console.error("[cloudseekr][home]",r.message||r),{class:[],filters:{}}}}
async function H7i(t,e){let r=ICr(t.body?.page);try{let n=await U4(t.server),i=t.body?.filters||t.body?.extend||{},s=await tR("/vidsite/vs/qryPageColumnVideo",{columnId:fj(t.body?.id),cateIdList:[fj(i.time),fj(i.type),fj(i.region)],pageIndex:r,pageSize:dst},n);return SCr(s,r,dst)}catch(n){return console.error("[cloudseekr][category]",n.message||n),{page:r,pagecount:1,limit:dst,total:0,list:[]}}}
async function V7i(t,e){try{let r=await U4(t.server);await hst(r);let n=Array.isArray(t.body?.id)?t.body.id[0]:t.body?.id,i=fj(n);if(!i)return{list:[]};let s=await tR("/vidsite/vs/qryVideoDetail",{videoId:i,fprint:pst},r);if(!s)return{list:[]};let a=eR(s.cateNameList).map(Ad).filter(Boolean),o={vod_id:String(s.id??i),vod_name:Ad(s.title),vod_pic:Ad(s.appCoverUrl||s.pcCoverUrl),vod_year:a.find(u=>/^\d{4}$/.test(u))||"",type_name:a.join("/"),vod_actor:Ad(s.actor),vod_director:Ad(s.director),vod_remarks:s.score==null?"":`${s.score}\u5206`,vod_content:Ad(s.remark)},c=Ad(s.resUrl);if(c){let u=null;try{u=await ur(c,t)}catch(l){console.warn("[cloudseekr][pan-detail]",l.message||l)}u?.froms&&u?.urls&&(o.vod_play_from=u.froms,o.vod_play_url=u.urls),o.vod_links=eR(u?.links).length?u.links:[{name:"\u8D44\u6E90\u5730\u5740",url:c}]}return{list:[o]}}catch(r){return console.error("[cloudseekr][detail]",r.message||r),{list:[]}}}
async function G7i(t,e){return await xr(t,e)}
async function Q7i(t,e){let r=ICr(t.body?.page),n=Ad(t.body?.wd);if(!n)return{page:r,pagecount:1,limit:K0e,total:0,list:[]};try{let i=await U4(t.server),s=await tR("/vidsite/vs/qryPageColumnVideo",{columnId:0,cateIdList:[0,0,0],pageIndex:r,pageSize:K0e,searchKey:n},i);return SCr(s,r,K0e)}catch(i){return console.error("[cloudseekr][search]",i.message||i),{page:r,pagecount:1,limit:K0e,total:0,list:[]}}}
var wCr={meta:{key:"cloudseekr",name:"\u300C\u76D8\u300DCLOUDSEEK",type:3},api:async t=>{t.post("/init",q7i),t.post("/home",j7i),t.post("/category",H7i),t.post("/detail",V7i),t.post("/play",G7i),t.post("/search",Q7i),t.get("/proxy/:site/:what/:flag/:shareId/:fileId/:end",lr)},check:U4};

export default {
    meta: {key: 'cloudseekr', name: "CLOUDSEEK", type: 3},
    api: async (fastify) => {
        await wCr.api(fastify);
        // 轻量探活：打一次 qryColumn（栏目列表），确认上游域名与接口可用，不做真实搜索
        const test = async (request) => {
            const t0 = Date.now();
            try {
                const url = await U4(request.server);
                const cols = await tR('/vidsite/vs/qryColumn', {fprint: pst}, url);
                const ok = Array.isArray(cols);
                return {ok, url, ms: Date.now() - t0, message: ok ? '' : '上游栏目列表异常'};
            } catch (e) {
                return {ok: false, url: '', ms: Date.now() - t0, message: e?.message || '探活失败'};
            }
        };
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
