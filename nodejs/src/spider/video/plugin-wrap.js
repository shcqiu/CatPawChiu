// 上游风格站源的插件包装（原 src/extracted-douer/register.js 的接入层）
//
// 2026-12-07：上游 runtime（src/extracted-douer/runtime.cjs，28 个站源的实现体）已从构建下线，
// register.js 不再被任何入口引用。移植自上游的站源（hongguo 等）仍按上游宿主的语义写插件，
// 所以把 wrapApi 单独留在 src 里，既不丢功能也不引入 runtime.cjs。
//
// 上游站源在插件里统一用 t.server.db / t.server.inject / t.server.prefix 取上下文，
// 而本项目的 fastify 插件实例上 .server 是 http.Server，不是 fastify 实例。
// 这里用 Proxy 把 .server 指向实例自身（等价于上游宿主的语义），其余属性照常透传。
//
// 另外上游的部分网盘类站源在 detail 里用 vod_links（资源地址）而不是 vod_play_from/url，
// 本项目客户端只认 vod_play_from/url，这里在 onSend 里统一归一成线路。
/**
 * 哔站（doubi）detail 会给出两条线路：普通「豆哔」和「豆哔 MPD」。
 * 普通线路 只返回 DASH 的视频轨，播放器拿不到音轨 —— 表现为「有画面没声音」。
 * 「豆哔 MPD」走本项目内置的 /proxy/dash 音视频合一代理，才有声音。
 *
 * 客户端默认选第一条线路，所以这里把 MPD 线路整体提到最前面，
 * 并保持 vod_play_from 与 vod_play_url 按 $$$ 切分后的下标一一对应。
 *
 * 2026-12-07 备注：豆哔站源已随 runtime 下线；这段「MPD 线路提前」对 hongguo
 * 等其它可能给出多线路 / MPD 的移植源同样适用，故保留。
 */
function preferDashPlayFrom(text) {
  try {
    const data = JSON.parse(text);
    const list = Array.isArray(data?.list) ? data.list : [];
    let changed = false;
    for (const vod of list) {
      const from = String(vod?.vod_play_from || '');
      const urls = String(vod?.vod_play_url || '');
      if (!from || !urls) continue;
      const froms = from.split('$$$');
      const urlParts = urls.split('$$$');
      if (froms.length !== urlParts.length || froms.length < 2) continue;

      const dashIdx = froms.findIndex(f => /mpd/i.test(f));
      if (dashIdx <= 0) continue; // 没有 MPD 线路，或已经在第一位

      const reorder = (arr) => [arr[dashIdx], ...arr.filter((_, i) => i !== dashIdx)];
      vod.vod_play_from = reorder(froms).join('$$$');
      vod.vod_play_url = reorder(urlParts).join('$$$');
      changed = true;
    }
    return changed ? JSON.stringify(data) : text;
  } catch (e) {
    return text;
  }
}

export function wrapApi(api) {
  if (typeof api !== 'function') return api;
  return function catpawDouerPlugin(instance, opts, done) {
    const proxy = new Proxy(instance, {
      get(target, prop) {
        if (prop === 'server') return proxy;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
      set(target, prop, value) {
        return Reflect.set(target, prop, value, target);
      },
      has(target, prop) {
        return Reflect.has(target, prop);
      },
    });

    instance.addHook('onSend', async (request, reply, payload) => {
      const url = String(request?.url || '');
      if (url.endsWith('/detail')) {
        if (typeof payload !== 'string') return payload;

        // 1) 哔站线路顺序：把「MPD」线路提到第一位（见 preferDashPlayFrom）
        if (payload.indexOf('MPD') > 0) payload = preferDashPlayFrom(payload);

        // 2) 网盘类 vod_links → vod_play_from/url
        if (payload.indexOf('vod_links') < 0) return payload;
        try {
          const data = JSON.parse(payload);
          const list = Array.isArray(data?.list) ? data.list : [];
          let touched = false;
          for (const vod of list) {
            const links = Array.isArray(vod?.vod_links) ? vod.vod_links.filter(l => l && l.url) : [];
            if (!links.length) continue;
            if (vod.vod_play_from && vod.vod_play_url) continue; // 已有原生线路，保留
            vod.vod_play_from = links.map((l, i) => String(l.name || `资源${i + 1}`)).join('$$$');
            vod.vod_play_url = links.map(l => `资源$${l.url}`).join('$$$');
            touched = true;
          }
          return touched ? JSON.stringify(data) : payload;
        } catch (e) {
          return payload;
        }
      }
      // 网盘直链类：play 解析不出来时退化成原样透传，交给客户端的网盘解析器
      if (url.endsWith('/play')) {
        const id = String(request?.body?.id || '');
        if (!/^https?:\/\//i.test(id)) return payload;
        const text = typeof payload === 'string' ? payload.trim() : '';
        let empty = text === '' || text === 'null' || text === '{}';
        if (!empty) {
          try {
            const obj = JSON.parse(text);
            const u = obj?.url;
            empty = !u || (typeof u === 'string' && !u) || (Array.isArray(u) && !u.length);
          } catch (e) {
            empty = false;
          }
        }
        if (empty) return JSON.stringify({parse: 0, url: [['资源', id]]});
        return payload;
      }
      return payload;
    });

    const ret = api(proxy);
    if (ret && typeof ret.then === 'function') return ret;
    if (typeof done === 'function') done();
    return ret;
  };
}
