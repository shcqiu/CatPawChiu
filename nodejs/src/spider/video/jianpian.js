/**
 * 荐片（jianpian）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';

var _A={host:"https://api.ztcgi.com",headers:{"User-Agent":"Mozilla/5.0 (Linux; Android 9; V2196A Build/PQ3A.190705.08211809; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/91.0.4472.114 Mobile Safari/537.36;webank/h5face;webank/1.0;netType:NETWORK_WIFI;appVersion:416;packageName:com.jp3.xg3",Referer:"https://api.ztcgi.com",Accept:"application/json"},imgHost:"https://img.ztfgh.com"};
function aHi(){return[{type_id:"1",type_name:"\u7535\u5F71"},{type_id:"2",type_name:"\u7535\u89C6\u5267"},{type_id:"3",type_name:"\u52A8\u6F2B"},{type_id:"4",type_name:"\u7EFC\u827A"}]}
function kdt(t){let e=String(t||"").trim();return e?/^https?:\/\//i.test(e)?e:e.startsWith("//")?`https:${e}`:`${_A.imgHost}${e.startsWith("/")?e:`/${e}`}`:""}
async function oHi(t,e){return{}}
async function cHi(t,e){return{class:aHi(),filters:{},list:[]}}
async function uHi(t,e){let r=t.body.id,i=t.body.page||1;i==0&&(i=1);try{let s=`${_A.host}/api/crumb/list?fcate_pid=${r}&category_id=&area=&year=&type=&sort=&page=${i}`,o=(await we.get(s,{headers:_A.headers,timeout:15e3,proxy:!1})).data,u=(Array.isArray(o.data)?o.data:[]).map(m=>({vod_id:String(m.id),vod_name:m.title||"",vod_pic:kdt(m.path||""),vod_remarks:m.mask||""})).filter(m=>m.vod_id&&m.vod_name),l=parseInt(i,10)||1,x=u.length>0,d=x?l+1:l,f=Number(o?.per_page||0)||u.length||20,p=Number(o?.total||0),h=(l-1)*f+u.length+(x?1:0);return{page:l,pagecount:d,limit:f,total:p>0?p:h,list:u}}catch{return{list:[],page:parseInt(i,10)||1,pagecount:1,limit:20,total:0}}}
async function lHi(t,e){let r=Array.isArray(t.body.id)?t.body.id:[t.body.id],n=[];for(let i of r)try{let s=`${_A.host}/api/video/detailv2?id=${i}`,o=(await we.get(s,{headers:_A.headers,timeout:15e3,proxy:!1})).data.data,c={vod_id:String(o.id||i),vod_name:o.title||"",vod_pic:kdt(o.thumbnail||o.path||o.tvimg||""),type_name:(o.types||[]).map(d=>d.name).join("/")||"",vod_year:o.year||"",vod_area:o.area||"",vod_remarks:o.mask||"",vod_actor:(o.actors||[]).map(d=>d.name).join("/")||"",vod_director:(o.directors||[]).map(d=>d.name).join("/")||"",vod_content:o.description||"",vod_play_from:"",vod_play_url:""},u=Array.isArray(o.source_list_source)?o.source_list_source:[],l=[],x=[];u.forEach((d,f)=>{let p=d.name||d.source_name||`\u7EBF\u8DEF${f+1}`;if(p==="\u5E38\u89C4\u7EBF\u8DEF")return;let h=Array.isArray(d.source_list)?d.source_list:[],m=[];h.forEach((g,y)=>{let b=g.source_name||g.name||`\u7B2C${y+1}\u96C6`,A=g.url||g.play_url||"";A&&m.push(`${b}$${A}`)}),m.length>0&&(l.push(p),x.push(m.join("#")))}),c.vod_play_from=l.join("$$$"),c.vod_play_url=x.join("$$$"),n.push(c)}catch{}return{list:n}}
async function xHi(t,e){let r=t.body.id,n=r.startsWith("//")?`https:${r}`:r;return n.includes(".m3u8")||n.includes(".mp4")?{parse:0,url:n,header:_A.headers}:{parse:1,url:n,header:{}}}
async function dHi(t,e){let r=t.body.page,n=t.body.wd,i=r||1;i==0&&(i=1);try{let s=`${_A.host}/api/v2/search/videoV2?key=${encodeURIComponent(n)}&category_id=88&page=${i}&pageSize=20`,o=(await we.get(s,{headers:_A.headers,timeout:15e3,proxy:!1})).data,u=(Array.isArray(o.data)?o.data:[]).map(x=>({vod_id:String(x.id),vod_name:x.title||"",vod_pic:kdt(x.thumbnail||x.path||""),vod_remarks:x.mask||""})).filter(x=>x.vod_id&&x.vod_name),l=o.total||0;return{page:parseInt(i),pagecount:u.length>0?parseInt(i)+1:parseInt(i),total:l,list:u}}catch{return{list:[],page:parseInt(i),pagecount:1}}}
async function fHi(t,e){try{let r=t.server.prefix,n={},i=await t.server.inject().post(`${r}/init`);if(n.init=i.json(),i=await t.server.inject().post(`${r}/home`),n.home=i.json(),n.home.class.length>0&&(i=await t.server.inject().post(`${r}/category`).payload({id:n.home.class[0].type_id,page:1}),n.category=i.json(),n.category.list.length>0&&(i=await t.server.inject().post(`${r}/detail`).payload({id:n.category.list[0].vod_id}),n.detail=i.json(),n.detail.list&&n.detail.list.length>0))){n.play=[];for(let s of n.detail.list){let a=s.vod_play_from.split("$$$"),o=s.vod_play_url.split("$$$");for(let c=0;c<a.length;c++){let u=a[c],l=o[c].split("#");for(let x=0;x<l.length&&x<2;x++)i=await t.server.inject().post(`${r}/play`).payload({flag:u,id:l[x].split("$")[1]}),n.play.push(i.json())}}}return i=await t.server.inject().post(`${r}/search`).payload({wd:"\u7231",page:1}),n.search=i.json(),{...n,ok:!0}}catch(r){return{ok:!1,err:r.message,tip:"check debug console output"}}}
var GUr={meta:{key:"jianpian",name:"\u300C\u76F4\u300D\u8350\u7247",type:3},api:async t=>{t.post("/init",oHi),t.post("/home",cHi),t.post("/category",uHi),t.post("/detail",lHi),t.post("/play",xHi),t.post("/search",dHi),t.get("/test",fHi)}};

export default {
    meta: {key: 'jianpian', name: "荐片", type: 3},
    api: async (fastify) => {
        await GUr.api(fastify);
        if (typeof GUr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await GUr.check(request.server)}));
        }
    },
};
