/**
 * 并发上限映射。
 *
 * pan.js 详情页原来用 `Promise.allSettled(shareUrls.map(...))` 全并发：一部片子挂 3~6 个网盘时
 * 会同时打 6 个网盘接口，容易被限流、也容易把 socket 打满。这里统一收一个上限，
 * 保持「按原顺序出结果」和「单个失败不影响其它」两个原有语义。
 *
 * 单个任务抛错不会中断其它任务，错误以 {ok:false,error} 交回调用方决定怎么处理。
 */
export async function mapLimit(items, limit, fn) {
    const list = Array.from(items || [])
    const max = Math.max(1, Math.floor(Number(limit) || 1))
    const results = new Array(list.length)
    let cursor = 0

    async function worker() {
        for (; ;) {
            const index = cursor++
            if (index >= list.length) return
            try {
                results[index] = {ok: true, value: await fn(list[index], index)}
            } catch (error) {
                results[index] = {ok: false, error}
            }
        }
    }

    const workers = []
    const size = Math.min(max, list.length)
    for (let i = 0; i < size; i++) workers.push(worker())
    await Promise.all(workers)
    return results
}

/** 与 Promise.allSettled 同形的封装，便于直接替换全并发实现 */
export async function settledLimit(items, limit, fn) {
    const results = await mapLimit(items, limit, fn)
    return results.map((r) => (r.ok
        ? {status: 'fulfilled', value: r.value}
        : {status: 'rejected', reason: r.error}))
}
