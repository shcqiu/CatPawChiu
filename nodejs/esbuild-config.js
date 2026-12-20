import * as esbuild from 'esbuild';
import fs from 'fs';
import { createHash } from 'crypto';
import {cleanDist, PKG_FILES} from './tools/package-files.mjs';

await esbuild.build({
    entryPoints: ['src/index.config.js'],
    outfile: 'dist/index.config.js',
    bundle: true,
    minify: false,
    write: true,
    charset: 'utf8',
    format: 'cjs',
    platform: 'node',
    target: 'node18',
    sourcemap: process.env.NODE_ENV === 'development' ? 'inline' : false,
    plugins: [genMd5()],
});

function genMd5() {
    return {
        name: 'gen-output-file-md5',
        setup(build) {
            build.onEnd(async (_) => {
                const md5 = createHash('md5').update(fs.readFileSync('dist/index.config.js')).digest('hex');
                fs.writeFileSync('dist/index.config.js.md5', md5);
            });
        },
    };
}

// 构建收尾：dist 只留整包该有的文件，数据库和历史备份一律清掉
// （陌上尘.db.json 是首次启动生成的用户数据，跟包发出去会覆盖用户的站源配置）
const {removed, extra} = cleanDist('dist');
if (removed.length) console.log('已清理 dist 里不该进包的文件：' + removed.join(', '));
if (extra.length) console.warn('! dist 里有不在整包清单里的文件（未删除，请确认是否要发出去）：' + extra.join(', '));
console.log('整包产物清单：' + PKG_FILES.join(', '));
